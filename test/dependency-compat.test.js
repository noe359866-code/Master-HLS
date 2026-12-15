import assert from 'node:assert/strict';
import test from 'node:test';
import * as cheerio from 'cheerio';

// css-what 8 is intentionally overridden under cheerio-select 2 / css-select 5
// until that chain updates. Exercise selectors used by the real scrapers so a
// future npm install cannot silently break parsing while `npm audit` is clean.
test('Cheerio selectors still work with the patched css-what parser', () => {
  const $ = cheerio.load(`
    <main><article class="card" data-kind="movie"><a href="/watch"><span class="active">Film</span></a></article>
    <article class="card skip"><a href="/skip">Skip</a></article>
    <ul><li>First</li><li>Second</li></ul></main>`);
  assert.equal($('article.card:has(span.active):not(.skip)').length, 1);
  assert.equal($('main > article[data-kind="movie"] a[href$="/watch"]').text(), 'Film');
  assert.equal($('ul > li:nth-child(2)').text(), 'Second');
  assert.equal($('article.card').filter(':not(.skip)').length, 1);
});
