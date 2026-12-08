import { HttpStatus } from '@nestjs/common';

import { AppError, ErrorCode } from '../../common/errors';
import { Upstream, UpstreamHttpError } from '../../common/upstream';
import { OptimizationInput, OptimizationOutput, OptimizationProvider } from './routing.provider';

interface VroomStep {
  type: 'start' | 'job' | 'pickup' | 'delivery' | 'end' | 'break';
  id?: number;
  location_index: number;
  arrival: number;
  duration: number;
  distance?: number;
  service: number;
}
export interface VroomSolution {
  code: number;
  error?: string;
  unassigned: { id: number; type: 'job' | 'pickup' | 'delivery' }[];
  routes: { steps: VroomStep[] }[];
}

/** VROOM (behind services/optimization) solving on the routing engine's matrices. */
export class VroomAdapter implements OptimizationProvider {
  constructor(
    private readonly http: Upstream,
    private readonly timeoutMs: number
  ) {}

  /** The VROOM problem for the input: one vehicle, jobs and pickup→delivery shipments. */
  static problem(input: OptimizationInput) {
    const amount = input.vehicle.capacity !== undefined ? [1] : undefined;
    return {
      vehicles: [
        {
          id: 1,
          profile: input.profile,
          start_index: input.vehicle.startIndex,
          ...(input.vehicle.endIndex !== undefined ? { end_index: input.vehicle.endIndex } : {}),
          ...(input.vehicle.capacity !== undefined ? { capacity: [input.vehicle.capacity] } : {})
        }
      ],
      // Capacity counts parcels picked up on the way (shipments); jobs carry no amount.
      jobs: input.jobs.map(j => ({ id: j.id, location_index: j.index, service: j.serviceS })),
      shipments: input.shipments.map(s => ({
        ...(amount ? { amount } : {}),
        pickup: { id: s.id, location_index: s.pickup.index, service: s.pickup.serviceS },
        delivery: { id: s.id, location_index: s.delivery.index, service: s.delivery.serviceS }
      })),
      matrices: { [input.profile]: { durations: input.durations, distances: input.distances } }
    };
  }

  async solve(input: OptimizationInput): Promise<OptimizationOutput> {
    let sol: VroomSolution;
    try {
      sol = await this.http.post<VroomSolution>('/solve', VroomAdapter.problem(input), this.timeoutMs);
    } catch (e) {
      if (e instanceof UpstreamHttpError) {
        const body = (e.body ?? {}) as { error?: string };
        if (e.status === 429) {
          throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.UPSTREAM_UNAVAILABLE, 'The optimiser is busy; retry shortly', undefined, { 'Retry-After': '2' });
        }
        throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.VALIDATION_FAILED, `Optimisation problem rejected: ${body.error ?? e.status}`);
      }
      throw e;
    }
    const steps = (sol.routes[0]?.steps ?? []).filter(s => s.type !== 'break');
    return {
      steps: steps.map(s => ({
        type: s.type as OptimizationOutput['steps'][number]['type'],
        ...(s.id !== undefined ? { id: s.id } : {}),
        index: s.location_index,
        arrivalS: s.arrival,
        travelS: s.duration,
        distanceM: s.distance ?? 0,
        serviceS: s.service
      })),
      unassigned: sol.unassigned.map(u => ({ id: u.id, type: u.type }))
    };
  }

  async status(): Promise<{ ok: boolean; version?: string }> {
    const s = await this.http.get<{ status: string; vroom?: string }>('/health', {}, 3000);
    return { ok: s.status === 'ok', version: s.vroom };
  }
}
