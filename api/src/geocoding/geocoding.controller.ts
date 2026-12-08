import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { RequireScope } from '../auth/api-key.guard';
import { ApiErrors, envelopeExample } from '../common/swagger';
import { EXAMPLES } from '../examples';
import { AutocompleteQueryDto, ReverseQueryDto, SearchQueryDto } from './geocoding.dto';
import { GeocodingService } from './geocoding.service';

@ApiTags('geocoding')
@ApiSecurity('api-key')
@RequireScope('geocoding')
@Controller({ path: 'geocoding', version: '1' })
export class GeocodingController {
  constructor(private readonly geocoding: GeocodingService) {}

  @Get('search')
  @ApiOperation({
    summary: 'Search places and addresses (Khmer or English)',
    description:
      'Nominatim results first, then matches from the Khmer-aware name index. Every address field has a ' +
      '`sources` entry; a field with no source is null, never guessed. Commune, district and province come ' +
      'from the official boundaries (COD-AB).'
  })
  @ApiOkResponse({ description: 'Ranked results', schema: { example: envelopeExample(EXAMPLES.search) } })
  @ApiErrors(401, 403, 422, 429, 502, 503, 504)
  search(@Query() q: SearchQueryDto) {
    return this.geocoding.search(q);
  }

  @Get('reverse')
  @ApiOperation({
    summary: 'Address of a point',
    description: 'Admin units of the point itself; street and house number from the nearest OSM object (`place`).'
  })
  @ApiOkResponse({ description: 'The address', schema: { example: envelopeExample(EXAMPLES.reverse) } })
  @ApiErrors(401, 403, 422, 429, 502, 503, 504)
  reverse(@Query() q: ReverseQueryDto) {
    return this.geocoding.reverse(q);
  }

  @Get('autocomplete')
  @ApiOperation({
    summary: 'Suggestions while typing',
    description:
      'Matches unfinished words and parts of Khmer names (Khmer has no spaces between words). Results carry the ' +
      'admin units only; call search or reverse for the full address. Pass lat/lon to prefer nearby places.'
  })
  @ApiOkResponse({ description: 'Suggestions', schema: { example: envelopeExample(EXAMPLES.autocomplete) } })
  @ApiErrors(401, 403, 422, 429, 503)
  autocomplete(@Query() q: AutocompleteQueryDto) {
    return this.geocoding.autocomplete(q);
  }
}
