import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested
} from 'class-validator';

import { LatLonDto } from '../common/geo';

export const PROFILES = ['car', 'motorcycle'] as const;
export type ProfileName = (typeof PROFILES)[number];

class ProfileDto {
  @ApiProperty({ enum: PROFILES, example: 'motorcycle', description: 'motorcycle keeps off the toll expressway; see docs/routing-limitations.md' })
  @IsIn(PROFILES)
  profile: ProfileName;
}

class GeometryOptionsDto extends ProfileDto {
  @ApiPropertyOptional({ enum: ['polyline6', 'geojson'], default: 'polyline6', description: 'polyline6: encoded polyline, precision 6' })
  @IsOptional()
  @IsIn(['polyline6', 'geojson'])
  geometryFormat: 'polyline6' | 'geojson' = 'polyline6';

  @ApiPropertyOptional({ enum: ['en', 'km'], default: 'en', description: 'Turn-by-turn text is English only (no Khmer in Valhalla); km adds a warning' })
  @IsOptional()
  @IsIn(['en', 'km'])
  language: 'en' | 'km' = 'en';
}

export class StopDto extends LatLonDto {
  @ApiPropertyOptional({ example: 'JLT-000123', description: 'Your reference, echoed in waypoints' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  id?: string;
}

export class RouteRequestDto extends GeometryOptionsDto {
  @ApiPropertyOptional({ type: LatLonDto, description: "Driver's current position: the route starts here" })
  @IsOptional()
  @ValidateNested()
  @Type(() => LatLonDto)
  driverLocation?: LatLonDto;

  @ApiPropertyOptional({ type: LatLonDto, description: 'Pickup point, visited after the driver location and before the stops' })
  @IsOptional()
  @ValidateNested()
  @Type(() => LatLonDto)
  pickup?: LatLonDto;

  @ApiProperty({
    type: [StopDto],
    description: 'Stops in the order given (use /routing/optimize to choose the order). With neither driverLocation nor pickup, the first stop is the start.',
    example: [{ lat: 11.5696, lon: 104.9211, id: 'JLT-000123' }, { lat: 11.5500, lon: 104.9282, id: 'JLT-000124' }]
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(48)
  @ValidateNested({ each: true })
  @Type(() => StopDto)
  stops: StopDto[];

  @ApiPropertyOptional({ default: true, description: 'Include turn-by-turn steps' })
  @IsOptional()
  @IsBoolean()
  instructions: boolean = true;
}

export class MatrixRequestDto extends ProfileDto {
  @ApiProperty({ type: [LatLonDto], example: [{ lat: 11.5564, lon: 104.916 }, { lat: 11.5696, lon: 104.9211 }] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => LatLonDto)
  sources: LatLonDto[];

  @ApiProperty({ type: [LatLonDto], example: [{ lat: 11.55, lon: 104.9282 }, { lat: 11.5449, lon: 104.8922 }, { lat: 11.5793, lon: 104.8869 }] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => LatLonDto)
  destinations: LatLonDto[];
}

class TaskPointDto {
  @ApiProperty({ type: LatLonDto })
  @ValidateNested()
  @Type(() => LatLonDto)
  location: LatLonDto;

  @ApiPropertyOptional({ default: 0, description: 'Seconds spent at the stop (handover, parking)', example: 120 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3600)
  serviceS: number = 0;
}

export class JobDto extends TaskPointDto {
  @ApiProperty({ example: 'JLT-000123' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  id: string;
}

export class ShipmentDto {
  @ApiProperty({ example: 'JLT-000123', description: 'Parcel reference' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  id: string;

  @ApiProperty({ type: TaskPointDto, description: 'Where the parcel is collected' })
  @ValidateNested()
  @Type(() => TaskPointDto)
  pickup: TaskPointDto;

  @ApiProperty({ type: TaskPointDto, description: 'Where it is delivered (always after its pickup)' })
  @ValidateNested()
  @Type(() => TaskPointDto)
  delivery: TaskPointDto;
}

export class VehicleDto {
  @ApiProperty({ type: LatLonDto, description: "Driver's current position" })
  @ValidateNested()
  @Type(() => LatLonDto)
  start: LatLonDto;

  @ApiPropertyOptional({ type: LatLonDto, description: 'Where the route must end (e.g. the hub). Omit for an open route ending at the last stop.' })
  @IsOptional()
  @ValidateNested()
  @Type(() => LatLonDto)
  end?: LatLonDto;

  @ApiPropertyOptional({ example: 20, description: 'Most parcels on board at once (counts shipments)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  capacity?: number;
}

export class OptimizeRequestDto extends GeometryOptionsDto {
  @ApiProperty({ type: VehicleDto })
  @ValidateNested()
  @Type(() => VehicleDto)
  vehicle: VehicleDto;

  @ApiPropertyOptional({ type: [JobDto], description: 'Single stops (e.g. deliveries of parcels already on board)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(48)
  @ValidateNested({ each: true })
  @Type(() => JobDto)
  jobs: JobDto[] = [];

  @ApiPropertyOptional({
    type: [ShipmentDto],
    description: 'Pickup → delivery pairs',
    example: [
      { id: 'JLT-000123', pickup: { location: { lat: 11.5696, lon: 104.9211 } }, delivery: { location: { lat: 11.55, lon: 104.9282 }, serviceS: 120 } },
      { id: 'JLT-000124', pickup: { location: { lat: 11.5696, lon: 104.9211 } }, delivery: { location: { lat: 11.5449, lon: 104.8922 }, serviceS: 120 } }
    ]
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(24)
  @ValidateNested({ each: true })
  @Type(() => ShipmentDto)
  shipments: ShipmentDto[] = [];

  @ApiPropertyOptional({ default: false, description: 'Include turn-by-turn steps in the route' })
  @IsOptional()
  @IsBoolean()
  instructions: boolean = false;
}

/** Response shapes, documented through the examples. */
export interface RouteResult {
  profile: ProfileName;
  distanceM: number;
  /** Includes the profile's eta factor. */
  durationS: number;
  etaFactor: number;
  geometry: { format: 'polyline6'; value: string } | { format: 'geojson'; value: { type: 'LineString'; coordinates: [number, number][] } };
  waypoints: { role: 'driver' | 'pickup' | 'stop'; id?: string; lat: number; lon: number }[];
  legs: {
    from: number;
    to: number;
    distanceM: number;
    durationS: number;
    steps?: { instruction: string; maneuver: number; distanceM: number; durationS: number; streetNames: string[]; location: [number, number] }[];
  }[];
}

export interface MatrixResult {
  profile: ProfileName;
  etaFactor: number;
  /** [source][destination]; null = no route. */
  distancesM: (number | null)[][];
  durationsS: (number | null)[][];
}

export interface OptimizeResult {
  profile: ProfileName;
  stops: {
    type: 'start' | 'job' | 'pickup' | 'delivery' | 'end';
    id: string | null;
    lat: number;
    lon: number;
    /** Seconds after departure, eta factor applied to driving. */
    arrivalS: number;
    /** Road distance from the start, metres. */
    distanceM: number;
    serviceS: number;
  }[];
  unassigned: { id: string; type: 'job' | 'pickup' | 'delivery' }[];
  summary: { distanceM: number; durationS: number; drivingS: number; serviceS: number };
  route: RouteResult | null;
}
