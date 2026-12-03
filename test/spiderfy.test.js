import { test } from 'node:test';
import assert from 'node:assert/strict';
import Spiderfy from '../src/index.js';

const LEAVES = 6;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function createClusterSource(callbackApi) {
  const leaves = Array.from({ length: LEAVES }, (_, n) => ({
    type: 'Feature', properties: { n }, geometry: { type: 'Point', coordinates: [4.7, 50.88] },
  }));
  const source = { leafRequests: 0 };
  if (callbackApi) {
    source.getClusterLeaves = (clusterId, limit, offset, callback) => {
      source.leafRequests += 1;
      setTimeout(() => callback(null, leaves));
    };
  } else {
    // the 'sendAsync' marker routes Spiderfy to the promise-based (maplibre >= 4) branch
    source.getClusterLeaves = function getClusterLeaves() {
      source.leafRequests += 1;
      return new Promise(resolve => setTimeout(() => resolve(leaves))); // sendAsync
    };
  }
  source.getClusterExpansionZoom = () => Promise.resolve(20);
  return source;
}

function createMap() {
  const listeners = {};
  const layers = new Map();
  const sources = new Map();
  const map = {
    errors: [],
    on(type, fn) { (listeners[type] ||= []).push(fn); },
    once(type, fn) { this.on(type, fn); fn.once = true; },
    off(type, fn) { listeners[type] = (listeners[type] || []).filter(l => l !== fn); },
    fire(type, e = {}) {
      [...(listeners[type] || [])].forEach((fn) => {
        if (fn.once) this.off(type, fn);
        fn(e);
      });
    },
    listenerCount: type => (listeners[type] || []).length,
    getZoom: () => 10,
    getMaxZoom: () => 12,
    easeTo() {},
    getLayer: id => layers.get(id),
    getSource: id => sources.get(id),
    addSource(id, source) { sources.set(id, source); },
    removeSource(id) { sources.delete(id); },
    addLayer(layer) {
      if (layers.has(layer.id)) {
        map.errors.push(`Layer "${layer.id}" already exists on this map.`);
        return;
      }
      if (typeof layer.source === 'object') {
        map.addSource(layer.id, { ...layer.source, setData() {} });
        layers.set(layer.id, { ...layer, source: layer.id });
      } else {
        layers.set(layer.id, layer);
      }
    },
    removeLayer(id) { layers.delete(id); },
    moveLayer(id, beforeId) {
      if (!layers.has(beforeId)) map.errors.push(`Layer "${beforeId}" does not exist.`);
    },
    hasImage: () => false,
    addImage() {},
    removeImage() {},
    spiderLayerIds: () => [...layers.keys()].filter(id => id.includes('-spiderfy-')),
    queryRenderedFeatures(point) {
      return [...layers.values()]
        .filter(layer => layer.id === point.clusterLayer)
        .map(layer => ({ layer, properties: { cluster: true, cluster_id: 1 } }));
    },
    querySourceFeatures: () => [{ properties: { cluster_id: 1 }, geometry: { coordinates: [4.7, 50.88] } }],
  };
  return map;
}

function addClusterLayer(map, id, source) {
  map.addSource(id, source);
  map.addLayer({ id, type: 'symbol', source: id, layout: {}, paint: {} });
}

function setup({ callbackApi = false, forceSpiderifyMinZoom = 5 } = {}) {
  const map = createMap();
  const source = createClusterSource(callbackApi);
  addClusterLayer(map, 'markers', source);
  const spiderfy = new Spiderfy(map, { forceSpiderifyMinZoom });
  return { map, source, spiderfy };
}

const clickCluster = (map, clusterLayer = 'markers') => map.fire('click', { point: { clusterLayer } });

test('a single applyTo spiderfies a clicked cluster', async () => {
  const { map, spiderfy } = setup();
  spiderfy.applyTo('markers');
  map.fire('idle');
  clickCluster(map);
  await tick();
  assert.equal(map.spiderLayerIds().length, LEAVES * 2);
  assert.deepEqual(map.errors, []);
});

for (const callbackApi of [false, true]) {
  test(`re-applying to a re-added layer does not draw the spiderfication twice (callbackApi=${callbackApi})`, async () => {
    const { map, source, spiderfy } = setup({ callbackApi });
    spiderfy.applyTo('markers');
    map.fire('idle');
    map.removeLayer('markers');
    map.removeSource('markers');
    addClusterLayer(map, 'markers', source);
    spiderfy.applyTo('markers');
    map.fire('idle');

    assert.equal(map.listenerCount('click'), 1);
    clickCluster(map);
    await tick();
    assert.deepEqual(map.errors, []);
    assert.equal(map.spiderLayerIds().length, LEAVES * 2);
  });
}

test('unspiderfyAll detaches the handlers of every applyTo call', async () => {
  const { map, source, spiderfy } = setup();
  addClusterLayer(map, 'other', source);
  spiderfy.applyTo('markers');
  spiderfy.applyTo('markers');
  spiderfy.applyTo('other');
  map.fire('idle');

  spiderfy.unspiderfyAll();
  for (const type of ['click', 'zoom', 'zoomend', 'idle', 'mousemove']) {
    assert.equal(map.listenerCount(type), 0, `${type} listener left behind`);
  }
  clickCluster(map);
  clickCluster(map, 'other');
  await tick();
  assert.equal(source.leafRequests, 0);
  assert.deepEqual(map.spiderLayerIds(), []);
});

test('unspiderfyAll while cluster leaves are loading leaves nothing on the map', async () => {
  const { map, spiderfy } = setup();
  spiderfy.applyTo('markers');
  map.fire('idle');
  clickCluster(map);
  spiderfy.unspiderfyAll();
  await tick();
  assert.deepEqual(map.spiderLayerIds(), []);
  assert.deepEqual(map.errors, []);
});

test('unspiderfyAll while the expansion zoom is loading does not spiderfy afterwards', async () => {
  const { map, source, spiderfy } = setup({ forceSpiderifyMinZoom: null });
  spiderfy.applyTo('markers');
  map.fire('idle');
  clickCluster(map);
  spiderfy.unspiderfyAll();
  await tick();
  await tick();
  assert.equal(source.leafRequests, 0);
  assert.deepEqual(map.spiderLayerIds(), []);
});

test('two quick clicks on a cluster draw one spiderfication', async () => {
  const { map, spiderfy } = setup();
  spiderfy.applyTo('markers');
  map.fire('idle');
  clickCluster(map);
  clickCluster(map);
  await tick();
  assert.deepEqual(map.errors, []);
  assert.equal(map.spiderLayerIds().length, LEAVES * 2);
});

test('a cluster layer removed while its leaves load is not spiderfied', async () => {
  const { map, spiderfy } = setup();
  spiderfy.applyTo('markers');
  map.fire('idle');
  clickCluster(map);
  map.removeLayer('markers');
  await tick();
  assert.deepEqual(map.spiderLayerIds(), []);
  assert.deepEqual(map.errors, []);
});

test('one instance applied to two layers keeps both layers working', async () => {
  const { map, source, spiderfy } = setup();
  addClusterLayer(map, 'other', source);
  spiderfy.applyTo('markers');
  spiderfy.applyTo('other');
  map.fire('idle');
  assert.equal(map.listenerCount('click'), 2);

  clickCluster(map);
  await tick();
  assert.ok(map.spiderLayerIds().every(id => id.startsWith('markers-spiderfy-')));
  assert.equal(map.spiderLayerIds().length, LEAVES * 2);

  clickCluster(map, 'other');
  await tick();
  assert.ok(map.spiderLayerIds().every(id => id.startsWith('other-spiderfy-')));
  assert.equal(map.spiderLayerIds().length, LEAVES * 2);
  assert.deepEqual(map.errors, []);
});
