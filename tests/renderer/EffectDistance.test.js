import { afterEach, expect, it, vi } from 'vitest';
import MapHooks from 'Renderer/MapHooks.js';
import Effects from 'Renderer/Map/Effects.js';
import EffectManager from 'Renderer/EffectManager.js';

vi.mock('Renderer/EffectManager.js', () => ({ default: { spam: vi.fn(), remove: vi.fn() } }));

const undo = [];
afterEach(() => {
	undo.splice(0).forEach(remove => remove());
	Effects.free();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

it('resets each frame, ignores invalid values and isolates failing overrides', () => {
	const ctx = {};
	const frame = () => MapHooks.stage('begin', ctx);
	const set = value => MapHooks.register({ render: (_, context) => (context.effectDistance = value) });
	const off = set(56);
	undo.push(off);
	for (const bad of [NaN, Infinity, '70', -1, 0, 24, 97, null]) {
		undo.push(set(bad));
	}
	vi.spyOn(console, 'error').mockImplementation(() => {});
	const broken = vi.fn((_, context) => {
		context.effectDistance = 48;
		throw new Error('test');
	});
	undo.push(MapHooks.register({ render: broken }));
	expect(frame()).toBe(56);
	const last = set(96);
	undo.push(last);
	expect(frame()).toBe(96);
	last();
	expect(frame()).toBe(56);
	off();
	expect(frame()).toBeUndefined();
	expect(broken).toHaveBeenCalledOnce();
});

it('collects independent view requests for a host adapter only during begin', () => {
	const ctx = {};
	const frame = () => {
		expect(MapHooks.stage('begin', ctx)).toBeUndefined();
		expect(ctx.requestViewDistance).toBeUndefined();
		MapHooks.stage('end', ctx);
		return ctx.viewDistance;
	};
	expect(frame()).toBeNull();
	const ask = (...values) => MapHooks.register({
		render(stage, context) {
			if (stage === 'begin') values.forEach(context.requestViewDistance);
		}
	});
	const off = ask(56, 32);
	undo.push(off, ask(25, 96.5, '88', Infinity, 97));
	vi.spyOn(console, 'error').mockImplementation(() => {});
	undo.push(MapHooks.register({render(_, context) {
		context.requestViewDistance(96);
		throw new Error('test');
	}}));
	expect(frame()).toBe(56);
	off();
	expect(frame()).toBe(25);
	undo.forEach(remove => remove());
	expect(frame()).toBeNull();
});

it('offers the field to existing render hooks and releases distant emitters on opt-out', () => {
	const ctx = {};
	let enabled = true;
	undo.push(MapHooks.register({
		render(stage, frame) {
			if (stage === 'begin' && enabled && 'effectDistance' in frame) frame.effectDistance = 56;
		}
	}));
	const update = () => Effects.spam([0, 0, 0], 123, MapHooks.stage('begin', ctx));
	Effects.add({ name: 7, id: 8, pos: [25, 0, 0] });
	Effects.add({ name: 9, id: 8, pos: [57, 0, 0] });
	update();
	update();
	expect(EffectManager.spam).toHaveBeenCalledOnce();
	enabled = false;
	update();
	update();
	expect(EffectManager.remove).toHaveBeenCalledExactlyOnceWith(null, 7);
});
