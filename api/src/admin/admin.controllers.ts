import {
  Body,
  CanActivate,
  Controller,
  Delete,
  ExecutionContext,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Injectable,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength
} from 'class-validator';
import { timingSafeEqual, createHash } from 'crypto';
import { Request } from 'express';
import { promises as fs } from 'fs';
import { join } from 'path';

import { ApiKeyStore, SCOPES, Scope } from '../auth/api-keys';
import { AdminEnv, CONFIG } from '../common/config';
import { AppError, ErrorCode } from '../common/errors';

/** Every admin endpoint needs `Authorization: Bearer <ADMIN_TOKEN>`. */
@Injectable()
export class AdminTokenGuard implements CanActivate {
  private readonly expected: Buffer;

  constructor(@Inject(CONFIG) config: AdminEnv) {
    this.expected = createHash('sha256').update(config.ADMIN_TOKEN).digest();
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (req.path.startsWith('/health') || req.path === '/metrics') return true;
    const token = /^Bearer (.+)$/.exec(req.header('authorization') ?? '')?.[1];
    // Compare digests: constant time and independent of the token length.
    if (!token || !timingSafeEqual(createHash('sha256').update(token).digest(), this.expected)) {
      throw new AppError(HttpStatus.UNAUTHORIZED, ErrorCode.UNAUTHORIZED, 'Admin token required');
    }
    return true;
  }
}

const ORIGIN = /^https?:\/\/[^/\s]+$/;

export class CreateApiKeyDto {
  @ApiProperty({ example: 'order-service (production)' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @ApiProperty({ enum: SCOPES, isArray: true, example: ['geocoding', 'routing', 'optimization'] })
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(SCOPES, { each: true })
  scopes: Scope[];

  @ApiPropertyOptional({ default: 600, example: 600 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  rateLimitPerMinute?: number;

  @ApiPropertyOptional({
    example: ['https://maps.jalat.com'],
    description: 'Browser keys: the key works only from these origins (scheme://host[:port]). Server keys: omit.'
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(ORIGIN, { each: true, message: 'each origin must look like https://example.com' })
  allowedOrigins?: string[];

  @ApiPropertyOptional({ example: '2027-12-31T00:00:00Z' })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string;
}

export class UpdateApiKeyDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ enum: SCOPES, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(SCOPES, { each: true })
  scopes?: Scope[];

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  rateLimitPerMinute?: number;

  @ApiPropertyOptional({ description: 'Empty array removes the restriction' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(ORIGIN, { each: true, message: 'each origin must look like https://example.com' })
  allowedOrigins?: string[];

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string | null;
}

const notFound = () => new AppError(HttpStatus.NOT_FOUND, ErrorCode.NOT_FOUND, 'API key not found');

@ApiTags('api-keys')
@ApiBearerAuth()
@Controller({ path: 'api-keys', version: '1' })
export class ApiKeysController {
  constructor(private readonly keys: ApiKeyStore) {}

  @Post()
  @ApiOperation({ summary: 'Create a key. The key is shown only in this response; only its hash is stored.' })
  async create(@Body() body: CreateApiKeyDto) {
    const { key, record } = await this.keys.create(body);
    return { ...record, key };
  }

  @Get()
  @ApiOperation({ summary: 'List keys (without the keys themselves)' })
  list() {
    return this.keys.list();
  }

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return (await this.keys.get(id)) ?? Promise.reject(notFound());
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change name, scopes, limit, origins or expiry. Takes effect at once.' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateApiKeyDto) {
    return (await this.keys.update(id, body)) ?? Promise.reject(notFound());
  }

  @Delete(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke a key. Takes effect at once; the record is kept for audit.' })
  async revoke(@Param('id', ParseUUIDPipe) id: string) {
    return (await this.keys.revoke(id)) ?? Promise.reject(notFound());
  }
}

class RegionQuery {
  @ApiPropertyOptional({ example: 'cambodia' })
  @IsOptional()
  @Matches(/^[a-z0-9-]{1,40}$/)
  region?: string;
}

class HistoryQuery extends RegionQuery {
  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  limit: number = 50;
}

/** Read-only view of /map-data: versions, manifests, validation reports, pipeline history. */
@ApiTags('datasets')
@ApiBearerAuth()
@Controller({ version: '1' })
export class DatasetsController {
  constructor(@Inject(CONFIG) private readonly config: AdminEnv) {}

  private regionDir(region?: string) {
    return join(this.config.MAP_DATA_DIR, region ?? this.config.REGION);
  }

  private async readJson(path: string): Promise<Record<string, unknown> | null> {
    try {
      return JSON.parse(await fs.readFile(path, 'utf8'));
    } catch {
      return null;
    }
  }

  @Get('datasets')
  @ApiOperation({ summary: 'Published versions of a region, newest first, with the active one marked' })
  async list(@Query() q: RegionQuery) {
    const dir = this.regionDir(q.region);
    const active = await fs.realpath(join(dir, 'active')).then(p => p.split('/').pop()).catch(() => null);
    const names = await fs.readdir(join(dir, 'datasets')).catch(() => [] as string[]);
    const versions = [];
    for (const v of names.filter(n => !n.endsWith('.tmp'))) {
      const m = (await this.readJson(join(dir, 'datasets', v, 'manifest.json'))) as Record<string, any> | null;
      if (!m) continue;
      const val = (await this.readJson(join(dir, 'datasets', v, 'validation.json'))) as Record<string, any> | null;
      versions.push({
        version: v,
        active: v === active,
        publishedAt: m.published_at,
        osmTimestamp: m.osm_replication_timestamp,
        previousVersion: m.previous_version ?? null,
        tiles: { bytes: m.tiles?.bytes, tileCount: m.tiles?.tile_count, tool: `${m.tiles?.tool} ${m.tiles?.tool_version}` },
        routing: m.routing ? { bytes: m.routing.bytes, tool: `${m.routing.tool} ${m.routing.tool_version}`, profiles: Object.keys(m.routing.profiles ?? {}) } : null,
        validationPassed: val?.passed ?? null
      });
    }
    versions.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
    return { region: q.region ?? this.config.REGION, active, versions };
  }

  @Get('datasets/:version')
  @ApiOperation({ summary: 'Manifest and validation report of one version' })
  async get(@Param('version') version: string, @Query() q: RegionQuery) {
    if (!/^[0-9A-Za-z._-]{1,40}$/.test(version) || version.startsWith('.')) throw new AppError(HttpStatus.NOT_FOUND, ErrorCode.NOT_FOUND, 'Version not found');
    const base = join(this.regionDir(q.region), 'datasets', version);
    const manifest = await this.readJson(join(base, 'manifest.json'));
    if (!manifest) throw new AppError(HttpStatus.NOT_FOUND, ErrorCode.NOT_FOUND, 'Version not found');
    return { manifest, validation: await this.readJson(join(base, 'validation.json')) };
  }

  @Get('pipeline/history')
  @ApiOperation({ summary: 'Pipeline actions (publish, rollback, prune, admin-import…), newest first' })
  async history(@Query() q: HistoryQuery) {
    const text = await fs.readFile(join(this.regionDir(q.region), 'history.log'), 'utf8').catch(() => '');
    return text
      .split('\n')
      .filter(Boolean)
      .map(line => {
        const [at, action, version, previous] = line.split('\t');
        return { at, action, version, previous: previous && previous !== '-' ? previous : null };
      })
      .reverse()
      .slice(0, q.limit);
  }
}
