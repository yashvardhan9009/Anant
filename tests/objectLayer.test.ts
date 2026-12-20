import { describe, expect, it } from 'vitest';
import { ObjectLayer } from '../src/engine/ObjectLayer';
import type { SceneObject } from '../shared/worldState';

const tree = (y: number): SceneObject => ({
  id: 't1',
  realm: 'village',
  kind: 'tree',
  name: 'Tree',
  position: [0, y, 0],
  rotation: [0, 0, 0],
  scale: 1,
  color: '#228833',
  glow: false,
  floating: false,
  createdAt: 0,
});

describe('object physics under rewritten laws', () => {
  it('does not un-birth a mesh when time runs backward', () => {
    const layer = new ObjectLayer(() => 0);
    layer.sync([tree(0)], 't1', 0);
    for (let i = 0; i < 80; i++) layer.update(i * 0.02, 0.02, 1, false);
    const grown = layer.get('t1')!.built.root.scale.x;
    expect(grown).toBeCloseTo(1, 2);
    for (let i = 0; i < 40; i++) layer.update(1.6 - i * 0.02, -0.02, 1, false);
    expect(layer.get('t1')!.built.root.scale.x).toBeCloseTo(grown, 5);
    expect(layer.get('t1')!.vel.lengthSq()).toBeLessThan(0.01);
  });

  it('settles anti-gravity against a ceiling instead of integrating forever', () => {
    const layer = new ObjectLayer(() => 0);
    let rests = 0;
    layer.onRest = () => { rests++; };
    layer.sync([tree(1)], 't1', 0);
    for (let i = 0; i < 400; i++) layer.update(i * 0.02, 0.02, -1, false);
    const e = layer.get('t1')!;
    expect(e.holder.position.y).toBeLessThanOrEqual(48.01);
    expect(e.moving).toBe(false);
    const at = rests;
    const y = e.holder.position.y;
    for (let i = 0; i < 30; i++) layer.update(8 + i * 0.05, 0.05, -1, false);
    expect(layer.get('t1')!.moving).toBe(false);
    expect(layer.get('t1')!.holder.position.y).toBeCloseTo(y, 5);
    expect(rests).toBe(at);
  });

  it('keeps a spawned crystal on the retuned emission pulse', () => {
    const layer = new ObjectLayer(() => 0);
    layer.sync([{ ...tree(0), id: 'c1', kind: 'crystal', name: 'Crystal', color: '#66ccff' }], 'c1', 0);
    const mat = layer.get('c1')!.built.tint[0];
    layer.update(0, 0.02, 1, false);
    expect(mat.emissiveIntensity).toBeGreaterThan(0.25);
    expect(mat.emissiveIntensity).toBeLessThan(0.55);
    layer.update(Math.PI / 4, 0.02, 1, false);
    expect(mat.emissiveIntensity).toBeGreaterThan(0.25);
    expect(mat.emissiveIntensity).toBeLessThan(0.55);
  });

  it('snaps a released object above the anti-gravity ceiling instead of freezing it', () => {
    const layer = new ObjectLayer(() => 0);
    layer.sync([tree(60)], 't1', 0);
    const e = layer.get('t1')!;
    e.moving = false;
    layer.update(1, 0.02, -1, false);
    expect(e.holder.position.y).toBeCloseTo(48, 5);
    expect(e.moving).toBe(false);
  });
});
