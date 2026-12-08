import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { Gauge } from 'prom-client';

import { DatasetService } from '../common/infra';
import { registry } from '../common/observability';
import { GEOCODING_PROVIDER, GeocodingProvider } from '../geocoding/providers/geocoding.provider';

const seconds = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t / 1000 : undefined;
};

/**
 * Data freshness, read at scrape time, for the "dataset too old" and "replication lag" alerts:
 *   map_dataset_osm_timestamp_seconds{region,version}  OSM data date of the active dataset
 *   map_dataset_published_timestamp_seconds{region,version}
 *   geocoder_data_timestamp_seconds{engine}            Nominatim's data_updated
 * A source that can't be read leaves its gauge empty (the alerts also fire on absence).
 */
@Injectable()
export class FreshnessMetrics implements OnModuleDestroy {
  private readonly gauges: Gauge[];

  constructor(
    private readonly dataset: DatasetService,
    @Inject(GEOCODING_PROVIDER) private readonly geocoder: GeocodingProvider
  ) {
    const self = this;
    this.gauges = [
      new Gauge({
        name: 'map_dataset_osm_timestamp_seconds',
        help: 'OSM replication timestamp of the active dataset',
        labelNames: ['region', 'version'],
        registers: [registry],
        async collect() {
          this.reset();
          const m = await self.dataset.manifest().catch(() => undefined);
          const t = seconds(m?.osm_replication_timestamp);
          if (m && t !== undefined) this.labels(m.region, m.version).set(t);
        }
      }),
      new Gauge({
        name: 'map_dataset_published_timestamp_seconds',
        help: 'When the active dataset was published',
        labelNames: ['region', 'version'],
        registers: [registry],
        async collect() {
          this.reset();
          const m = await self.dataset.manifest().catch(() => undefined);
          const t = seconds(m?.published_at);
          if (m && t !== undefined) this.labels(m.region, m.version).set(t);
        }
      }),
      new Gauge({
        name: 'geocoder_data_timestamp_seconds',
        help: "The geocoder's data date (Nominatim data_updated: last replication applied)",
        labelNames: ['engine'],
        registers: [registry],
        async collect() {
          this.reset();
          const s = await self.geocoder.status().catch(() => undefined);
          const t = seconds(s?.dataUpdated);
          if (t !== undefined) this.labels('nominatim').set(t);
        }
      })
    ];
  }

  onModuleDestroy() {
    for (const g of this.gauges) registry.removeSingleMetric((g as unknown as { name: string }).name);
  }
}
