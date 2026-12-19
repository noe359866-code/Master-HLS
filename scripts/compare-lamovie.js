import { getBaseConfig } from '../src/config.js';
import { resolveLaMovieStreams } from '../src/providers/lamovie.js';
import { compact, probe } from './smoke-providers.js';

// Retained filename for local tooling compatibility. This now exercises only
// the registered LaMovie resolver; it no longer calls the retired LaMovieBot
// / SpinFlix worker or uses a third-party Referer.
const media = {
  type: 'movie', title: 'Interstellar', titles: ['Interestelar'], year: 2014,
  tmdbId: 157336, imdbId: 'tt0816692',
};
const config = { ...getBaseConfig({}), providerTimeoutMs: 20_000 };
const result = await probe(resolveLaMovieStreams, media, config);
const evidence = result.trace.map(compact).join(' ~ ') || '-';
console.log(`LaMovie: ${result.reason}; candidatos=${result.found}; verificados=${result.verified}; ` +
  `HLS=${result.hls}; evidencia=${evidence}`);
