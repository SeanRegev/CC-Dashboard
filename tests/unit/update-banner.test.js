'use strict';
// Core-version banner logic (renderer/components/update-banner.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'packages', 'app', 'src', 'renderer', 'components', 'update-banner.js')).href);

test('compareVersions: older / same / newer; anything else is unknown', async () => {
  const { compareVersions } = await load();
  assert.equal(compareVersions('0.3.0', '0.4.0'), 'older');
  assert.equal(compareVersions('0.4.0', '0.4.0'), 'same');
  assert.equal(compareVersions('v0.4.0', '0.4.0'), 'same');
  assert.equal(compareVersions('0.10.0', '0.9.0'), 'newer');
  assert.equal(compareVersions('0.4', '0.4.0'), 'same');
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0'), 'older');
  assert.equal(compareVersions('mock-0.1.0', '0.4.0'), 'unknown');
  assert.equal(compareVersions('', '0.4.0'), 'unknown');
  assert.equal(compareVersions('0.4.0', undefined), 'unknown');
});

test('bannerModel: older core -> restart text; newer -> warning; same or unknown -> nothing', async () => {
  const { bannerModel } = await load();
  const older = bannerModel('0.3.0', '0.4.0');
  assert.equal(older.kind, 'older');
  assert.equal(older.text, 'The background service is from version 0.3.0. Restart it to finish the update. Your agents will stop and can be resumed.');
  const newer = bannerModel('v0.9.0', '0.4.0');
  assert.equal(newer.kind, 'newer');
  assert.match(newer.text, /version 0\.9\.0.*newer than this app \(version 0\.4\.0\)/);
  assert.equal(bannerModel('0.4.0', '0.4.0'), null);
  assert.equal(bannerModel('mock-0.1.0', '0.4.0'), null);
  assert.equal(bannerModel('0.3.0', ''), null, 'the app version not known yet');
});
