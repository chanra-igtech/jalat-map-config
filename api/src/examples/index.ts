/**
 * Swagger response examples: real gateway responses captured from the running stack with
 * `node scripts/capture-examples.mjs` (data only; the envelope is added by envelopeExample()).
 */
import autocomplete from './autocomplete.json';
import matrix from './matrix.json';
import metadata from './metadata.json';
import optimize from './optimize.json';
import reverse from './reverse.json';
import route from './route.json';
import search from './search.json';
import styles from './styles.json';

export const EXAMPLES = { search, reverse, autocomplete, route, matrix, optimize, styles, metadata };
