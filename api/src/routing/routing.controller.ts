import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { RequireScope } from '../auth/api-key.guard';
import { ApiErrors, envelopeExample } from '../common/swagger';
import { EXAMPLES } from '../examples';
import { MatrixRequestDto, OptimizeRequestDto, RouteRequestDto } from './routing.dto';
import { RoutingService } from './routing.service';

@ApiTags('routing')
@ApiSecurity('api-key')
@Controller({ path: 'routing', version: '1' })
export class RoutingController {
  constructor(private readonly routing: RoutingService) {}

  @Post('route')
  @HttpCode(200)
  @RequireScope('routing')
  @ApiOperation({
    summary: 'Road route: driver → pickup → stops, in the given order',
    description:
      'Car or motorcycle (motorcycles keep off the toll expressway). Durations are free-flow times multiplied by the ' +
      "profile's eta factor; there is no live traffic. Limitations: docs/routing-limitations.md."
  })
  @ApiOkResponse({ description: 'The route', schema: { example: envelopeExample(EXAMPLES.route) } })
  @ApiErrors(401, 403, 422, 429, 502, 503, 504)
  route(@Body() body: RouteRequestDto) {
    return this.routing.route(body);
  }

  @Post('matrix')
  @HttpCode(200)
  @RequireScope('routing')
  @ApiOperation({
    summary: 'Distance and duration between every source and destination',
    description: 'At most 50 sources, 50 destinations and 2,500 cells. null = no road connection.'
  })
  @ApiOkResponse({ description: 'The matrix', schema: { example: envelopeExample(EXAMPLES.matrix) } })
  @ApiErrors(401, 403, 422, 429, 502, 503, 504)
  matrix(@Body() body: MatrixRequestDto) {
    return this.routing.matrix(body);
  }

  @Post('optimize')
  @HttpCode(200)
  @RequireScope('optimization')
  @ApiOperation({
    summary: 'Best stop order for one driver (VROOM), with the road route',
    description:
      'Jobs (single stops) and shipments (pickup → delivery pairs; a parcel is never delivered before it is collected). ' +
      'Open route by default: it ends at the last stop unless vehicle.end is given. At most 50 distinct locations.'
  })
  @ApiOkResponse({ description: 'Ordered stops and the route', schema: { example: envelopeExample(EXAMPLES.optimize) } })
  @ApiErrors(401, 403, 422, 429, 502, 503, 504)
  optimize(@Body() body: OptimizeRequestDto) {
    return this.routing.optimize(body);
  }
}
