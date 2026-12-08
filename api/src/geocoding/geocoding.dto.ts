import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf
} from 'class-validator';

import { Address, AddressSources } from './normalizer/address-normalizer';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

class LangQuery {
  @ApiPropertyOptional({ enum: ['en', 'km'], default: 'en', description: 'Language of names and the formatted address' })
  @IsOptional()
  @IsIn(['en', 'km'])
  lang: 'en' | 'km' = 'en';
}

class BiasQuery extends LangQuery {
  @ApiPropertyOptional({ example: 11.5564, description: "Bias towards this point (e.g. the user's position); needs lon" })
  @ValidateIf((o: BiasQuery) => o.lon !== undefined || o.lat !== undefined)
  @Type(() => Number)
  @IsLatitude()
  lat?: number;

  @ApiPropertyOptional({ example: 104.916, description: 'Bias towards this point; needs lat' })
  @ValidateIf((o: BiasQuery) => o.lon !== undefined || o.lat !== undefined)
  @Type(() => Number)
  @IsLongitude()
  lon?: number;
}

export class SearchQueryDto extends BiasQuery {
  @ApiProperty({ example: 'Central Market', description: 'Free text, Khmer or English (e.g. ផ្សារធំថ្មី)' })
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  q: string;

  @ApiPropertyOptional({ default: 5, minimum: 1, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit: number = 5;

  @ApiPropertyOptional({
    example: '104.85,11.50,104.95,11.60',
    description: 'Only results inside minLon,minLat,maxLon,maxLat'
  })
  @IsOptional()
  @Matches(/^-?\d+(\.\d+)?,-?\d+(\.\d+)?,-?\d+(\.\d+)?,-?\d+(\.\d+)?$/, { message: 'bbox must be minLon,minLat,maxLon,maxLat' })
  bbox?: string;

  @ApiPropertyOptional({
    example: 'Phnom Penh',
    description: 'Only results in this province: national code (12), pcode (KHM.003) or name (English or Khmer)'
  })
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(60)
  province?: string;
}

export class AutocompleteQueryDto extends BiasQuery {
  @ApiProperty({ example: 'Battamb', description: 'What the user has typed so far (2+ characters)' })
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  q: string;

  @ApiPropertyOptional({ default: 5, minimum: 1, maximum: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  limit: number = 5;
}

export class ReverseQueryDto extends LangQuery {
  @ApiProperty({ example: 11.5696 })
  @Type(() => Number)
  @IsLatitude()
  lat: number;

  @ApiProperty({ example: 104.9211 })
  @Type(() => Number)
  @IsLongitude()
  lon: number;
}

/** Response shapes (documented in Swagger through the examples in src/examples). */
export interface GeocodingResult {
  /** OSM object: N(ode), W(ay) or R(elation) + id, e.g. W377373297 */
  id: string;
  name: string | null;
  names: { km: string | null; en: string | null };
  /** For name-index matches: the name that matched the query. */
  matchedName?: string;
  category: string;
  type: string;
  lat: number;
  lon: number;
  address: Address;
  sources: AddressSources;
  /** Which engine found it. */
  source: 'nominatim' | 'name-index';
}

export interface ReverseResult {
  /** The point asked about. The admin units are those of this point. */
  lat: number;
  lon: number;
  address: Address;
  sources: AddressSources;
  /** The nearest OSM object the street and house number come from, if any. */
  place: { id: string; name: string | null; category: string; type: string; lat: number; lon: number; distanceM: number } | null;
}
