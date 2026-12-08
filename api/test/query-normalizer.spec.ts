import { isKhmer, nameIn, normalizeQuery, pickName } from '../src/geocoding/normalizer/query-normalizer';

describe('normalizeQuery', () => {
  it.each([
    ['ផ្ទះលេខ ១២ ផ្លូវ ១៣០', '12 ផ្លូវ 130'],
    ['#12, St. 130', '12, Street 130'],
    ['No. 5 st130', '5 Street 130'],
    ['Central​Market', 'CentralMarket'],
    ['  Central   Market ', 'Central Market'],
    ['Aeon Mall PP', 'Aeon Mall Phnom Penh'],
    ['Independence beach, SHV', 'Independence beach, Sihanoukville'],
    ['ផ្សារ ភ.ព', 'ផ្សារ ភ្នំពេញ']
  ])('%s → %s', (input, expected) => expect(normalizeQuery(input)).toBe(expected));

  it('composes Khmer text to NFC', () => {
    const decomposed = 'ភ្នំពេញ'.normalize('NFD');
    expect(normalizeQuery(decomposed)).toBe('ភ្នំពេញ'.normalize('NFC'));
  });

  it('leaves words that only contain an alias alone', () => {
    expect(normalizeQuery('Happy Hostel')).toBe('Happy Hostel');
    expect(normalizeQuery('Street 63')).toBe('Street 63');
    expect(normalizeQuery('Westin')).toBe('Westin');
  });
});

describe('names', () => {
  const both = { name: 'ផ្សារធំថ្មី', 'name:en': 'Central Market' };
  it('picks the tag in the requested language, never translating', () => {
    expect(pickName(both, 'km')).toBe('ផ្សារធំថ្មី');
    expect(pickName(both, 'en')).toBe('Central Market');
    expect(pickName({ name: 'Brown Coffee' }, 'km')).toBe('Brown Coffee'); // falls back to the only name
    expect(nameIn({ name: 'Brown Coffee' }, 'km')).toBeNull(); // but it is not a Khmer name
    expect(nameIn(both, 'km')).toBe('ផ្សារធំថ្មី');
  });
  it('detects Khmer script', () => {
    expect(isKhmer('ផ្សារ')).toBe(true);
    expect(isKhmer('Phsar')).toBe(false);
  });
});
