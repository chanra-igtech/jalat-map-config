import { AdminLookupRow, normalizeAddress } from '../src/geocoding/normalizer/address-normalizer';
import { fixture } from './helpers';

const PHNOM_PENH: AdminLookupRow[] = [
  { level: 1, pcode: 'KHM.012', code: 12, name_en: 'Phnom Penh', name_km: 'ភ្នំពេញ', unit_type: 'capital', source_id: 'cod-ab-khm', distance_m: 0 },
  { level: 2, pcode: 'KHM.012.002', code: 1202, name_en: 'Doun Penh', name_km: 'ដូនពេញ', unit_type: 'khan', source_id: 'cod-ab-khm', distance_m: 0 },
  { level: 3, pcode: 'KHM.012.002.001', code: 120201, name_en: 'Phsar Thmei Ti Muoy', name_km: null, unit_type: 'sangkat', source_id: 'cod-ab-khm', distance_m: 0 }
];

describe('normalizeAddress (docs/address-handling.md)', () => {
  const centralMarket = fixture<any[]>('nominatim-search-central-market.json')[0];

  it('takes admin units from the official boundaries, never from Nominatim keys', () => {
    // Nominatim says village "Sangkat Phsar Thmey Ti Muoy", town "Khan Daun Penh" (mis-ranked boundaries).
    const { address, sources } = normalizeAddress({ lang: 'en', nominatimAddress: centralMarket.address, ownTags: {}, admin: PHNOM_PENH });
    expect(address.commune).toMatchObject({ name: 'Phsar Thmei Ti Muoy', type: 'sangkat', typeLabel: 'Sangkat', code: 120201 });
    expect(address.district).toMatchObject({ name: 'Doun Penh', nameKm: 'ដូនពេញ', type: 'khan' });
    expect(address.province).toMatchObject({ name: 'Phnom Penh', type: 'capital' });
    expect(address.village).toBeNull(); // the commune mis-tagged as a village is not a village
    expect(sources).toMatchObject({ commune: 'cod-ab', district: 'cod-ab', province: 'cod-ab', village: null });
    expect(address.street).toBe('Calmette (Street 53)');
    expect(sources.street).toBe('osm');
  });

  it("drops Nominatim's calculated postcode; keeps only the object's own valid code", () => {
    expect(centralMarket.address.postcode).toBe('120201'); // calculated by Nominatim, not tagged
    const own = fixture<any>('nominatim-details-own-postcode.json');
    expect(own.calculated_postcode).not.toBe(own.addresstags.postcode);

    const none = normalizeAddress({ lang: 'en', nominatimAddress: centralMarket.address, ownTags: null, admin: PHNOM_PENH });
    expect(none.address.postalCode).toBeNull();
    expect(none.sources.postalCode).toBeNull();

    const tagged = normalizeAddress({ lang: 'en', nominatimAddress: {}, ownTags: { postcode: own.addresstags.postcode }, admin: PHNOM_PENH });
    expect(tagged.address.postalCode).toBe('12000');
    expect(tagged.sources.postalCode).toBe('osm');
  });

  it.each(['855', '12-000', 'KH 12000', '1234567'])('rejects malformed postcode %s', postcode => {
    expect(normalizeAddress({ lang: 'en', ownTags: { postcode }, admin: [] }).address.postalCode).toBeNull();
  });

  it('house number only from the object itself; own addr:street wins over the attached road', () => {
    const r = normalizeAddress({
      lang: 'en',
      nominatimAddress: { road: 'Street 136', house_number: '99' },
      ownTags: { housenumber: '12', street: 'Street 130' },
      admin: PHNOM_PENH
    });
    expect(r.address.houseNumber).toBe('12');
    expect(r.address.street).toBe('Street 130');
    expect(r.address.formatted).toBe('12 Street 130, Sangkat Phsar Thmei Ti Muoy, Khan Doun Penh, Phnom Penh, Cambodia');

    const noOwn = normalizeAddress({ lang: 'en', nominatimAddress: { road: 'Street 136', house_number: '99' }, ownTags: {}, admin: PHNOM_PENH });
    expect(noOwn.address.houseNumber).toBeNull();
  });

  it('village: a real village/hamlet name is kept, commune and district names are not', () => {
    const hamlet = normalizeAddress({ lang: 'en', nominatimAddress: { village: 'Sangkat Phsar Daeum Thkov', hamlet: 'Boeung Trabek' }, admin: [] });
    expect(hamlet.address.village).toBe('Boeung Trabek');
    for (const name of ['Khum Prek Leap', 'Krong Kampot', 'Srok Kean Svay', 'សង្កាត់ផ្សារថ្មីទី១', 'ឃុំព្រែកលៀប']) {
      expect(normalizeAddress({ lang: 'en', nominatimAddress: { village: name }, admin: [] }).address.village).toBeNull();
    }
    expect(normalizeAddress({ lang: 'en', nominatimAddress: { village: 'Phum Thmei' }, admin: [] }).sources.village).toBe('osm');
  });

  it('Khmer: unit type prefixes, English name kept (not translated) when no Khmer name exists', () => {
    const { address } = normalizeAddress({ lang: 'km', ownTags: { housenumber: '12', street: 'ផ្លូវ ១៣០' }, admin: PHNOM_PENH });
    expect(address.district?.name).toBe('ដូនពេញ');
    expect(address.commune?.name).toBe('Phsar Thmei Ti Muoy');
    expect(address.commune?.nameKm).toBeNull();
    expect(address.formatted).toBe('ផ្ទះលេខ 12 ផ្លូវ ១៣០ សង្កាត់ Phsar Thmei Ti Muoy ខណ្ឌដូនពេញ រាជធានីភ្នំពេញ កម្ពុជា');
    expect(address.country).toBe('កម្ពុជា');
  });

  it('outside every official unit: all admin fields null, nothing guessed', () => {
    const { address, sources } = normalizeAddress({ lang: 'en', nominatimAddress: { state: 'Kep', town: 'Krong Kep' }, admin: [] });
    expect([address.commune, address.district, address.province]).toEqual([null, null, null]);
    expect(Object.values(sources).every(s => s === null)).toBe(true);
    expect(address.formatted).toBe('Cambodia');
  });

  it('a unit of unknown type has no label', () => {
    const { address } = normalizeAddress({
      lang: 'en',
      admin: [{ level: 3, pcode: 'KHM.001.001.001', code: 10101, name_en: 'Banteay Neang', name_km: null, unit_type: null, source_id: 'x', distance_m: 88.4 }]
    });
    expect(address.commune).toMatchObject({ typeLabel: null, distanceM: 88 });
    expect(address.formatted).toBe('Banteay Neang, Cambodia');
  });
});
