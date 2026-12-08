import { registry } from '../src/common/observability';
import { FreshnessMetrics } from '../src/gateway/freshness.metrics';
import { MANIFEST, fakeDataset } from './helpers';

describe('FreshnessMetrics', () => {
  let m: FreshnessMetrics | undefined;
  afterEach(() => m?.onModuleDestroy());

  it('exposes the dataset and geocoder dates at scrape time', async () => {
    m = new FreshnessMetrics(fakeDataset(), { status: async () => ({ ok: true, dataUpdated: '2026-12-07T21:00:00+00:00' }) } as any);
    const text = await registry.metrics();
    expect(text).toContain(`map_dataset_osm_timestamp_seconds{region="cambodia",version="${MANIFEST.version}"} ${Date.parse('2026-12-07T21:21:35Z') / 1000}`);
    expect(text).toContain(`map_dataset_published_timestamp_seconds{region="cambodia",version="${MANIFEST.version}"} ${Date.parse('2026-12-08T12:00:00Z') / 1000}`);
    expect(text).toContain(`geocoder_data_timestamp_seconds{engine="nominatim"} ${Date.parse('2026-12-07T21:00:00Z') / 1000}`);
  });

  it('leaves a gauge empty when its source fails, without failing the scrape', async () => {
    m = new FreshnessMetrics({ manifest: async () => Promise.reject(new Error('no dataset')) } as any, { status: async () => Promise.reject(new Error('down')) } as any);
    const text = await registry.metrics();
    expect(text).toMatch(/# TYPE map_dataset_osm_timestamp_seconds gauge\n(?!map_dataset_osm_timestamp_seconds)/);
    expect(text).not.toMatch(/^geocoder_data_timestamp_seconds\{/m);
  });
});
