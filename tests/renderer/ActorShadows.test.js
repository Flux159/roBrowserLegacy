import { describe, it, expect, vi } from 'vitest';
import MapHooks from 'Renderer/MapHooks.js';
import { project } from 'Renderer/ActorShadows.js';

const light = { direction: new Float32Array([1, -2, 0]) };
const flat = [0, 0, 0, 0];
const draw = (frame, x = 0, cell = flat) => project(frame, [x, 0, 3], 3, cell);

describe('actor shadows', () => {
	it('projects away from vanilla light and anchors to ground at actor height', () => {
		const frame = MapHooks.actorShadows(light);
		expect(frame.mode).toBe('projected');
		expect(draw(frame)).toMatchObject({ dx: -0.5, altitude: 3, lift: 0, opacity: 0.6, color: [0, 0, 0] });
		expect(draw(frame, 0, [0, 1, 2, 3])).toMatchObject({ slopeX: 1, slopeZ: 2 });
		expect(draw(MapHooks.actorShadows({ direction: [-1, -0.01, 0] })).dx).toBe(2.5);
		for (const direction of [undefined, [0, -1, 0], [1, 1, 0], [NaN, -1, 0]]) {
			expect(draw(MapHooks.actorShadows({ direction }))).toBeNull();
		}
	});

	it('uses the live ground ambient term unless an explicit shadow tint wins', () => {
		const map = { ...light, ambient: [0.5, 0.25, 0], diffuse: [1, 1, 1], env: [1, 0.5, 0.25] };
		expect(MapHooks.actorShadows(map).color).toEqual([0.5, 0.125, 0]);
		const remove = MapHooks.register({
			light: () => ({ ambient: [0, 0.25, 0.75] }),
			actorShadows: () => ({ opacity: 0.6 })
		});
		const black = MapHooks.register({ actorShadows: () => ({ color: [0, 0, 0] }) });
		try {
			expect(MapHooks.actorShadows(MapHooks.light(map)).color).toEqual([0, 0, 0]);
			black();
			expect(MapHooks.actorShadows(MapHooks.light(map)).color).toEqual([0, 0.25, 0.75]);
			expect(MapHooks.actorShadows({ ...map, ambient: [0, 0, 0] }).color).toEqual([0, 0, 0]);
		} finally {
			remove();
			black();
		}
	});

	it('moves the projection across a local light, rejects range and sources below the feet', () => {
		const remove = MapHooks.register({
			actorShadows: () => ({
				directional: null,
				points: [
					{ world: [2.5, -5, 0.5], radius: 4 },
					{ world: [3, 0, 0], radius: 30 }
				]
			})
		});
		try {
			const frame = MapHooks.actorShadows(light);
			expect(draw(frame)).toMatchObject({ dx: -1, opacity: 0.3 });
			expect(draw(frame, 4).dx).toBe(1);
			expect(draw(frame, 9)).toBeNull();
		} finally {
			remove();
		}
	});

	it('uses the nearby second lamp when walking under a stronger ceiling light', () => {
		const frame = MapHooks.actorShadows(light);
		frame.directional = null;
		frame.points = [
			{ world: [0.5, -6, 0.5], radius: 4.48, strength: 0.62 },
			{ world: [2, -6, 0.5], radius: 4.48, strength: 0.589 }
		];
		const under = project(frame, [0, 0, 3], 3, flat);
		expect(under.dx).toBeCloseTo(-0.5);
		expect(under.opacity).toBeCloseTo(0.6 * 0.589 * (1 - 11.25 / 4.48 ** 2));
		expect(project(frame, [0.16, 0, 3], 3, flat).source).toEqual(frame.points[1].world);
		frame.points.pop();
		expect(project(frame, [0, 0, 3], 3, flat)).toBeNull();
	});

	it('keeps near ties stable, then fades between opposite lights without collapsing at the midpoint', () => {
		const frame = MapHooks.actorShadows(light);
		frame.directional = null;
		frame.points = [
			{ world: [-1.5, -5, 0.5], radius: 8, strength: 0.8 },
			{ world: [2.5, -5, 0.5], radius: 8, strength: 0.79 }
		];
		function sample(tick, previous) {
			return project({ ...frame, tick }, [0, 0, 3], 3, flat, previous);
		}
		const first = sample(0);
		frame.points[1].strength = 0.81;
		frame.points.reverse();
		const stable = sample(16, first);
		expect(stable.dx).toBe(1);
		frame.points[0].strength = 1;
		const start = sample(32, stable);
		expect(start.from.dx).toBe(1);
		expect(start.opacity).toBe(0);
		const mid = sample(132, start);
		expect(mid.dx).toBe(-1);
		expect(mid.from.dx).toBe(1);
		expect(mid.opacity).toBeCloseTo(0.2625);
		expect(mid.from.opacity).toBeCloseTo(first.opacity / 2);
		const end = sample(240, mid);
		expect(end.from).toBeUndefined();
		expect(end.opacity).toBeCloseTo(0.525);
		expect(sample(900, first).from).toBeUndefined();
	});

	it('merges by field, snapshots RGB, handles invalid input and restores vanilla on disposal', () => {
		const color = [0.1, 0.2, 0.3];
		const hook = { actorShadows: vi.fn(() => ({ color, opacity: 0.5, length: 2, mode: 'classic' })) };
		const first = MapHooks.register(hook);
		const last = MapHooks.register({
			actorShadows: () => ({ mode: 'off', color: [1, 2, 3], opacity: NaN, length: -1, points: Array(17) })
		});
		try {
			const frame = MapHooks.actorShadows(light);
			color[0] = 1;
			expect(frame).toMatchObject({ mode: 'off', color: [0.1, 0.2, 0.3], opacity: 0.5, length: 2, points: [] });
			expect(hook.actorShadows).toHaveBeenCalledTimes(1);
			last();
			expect(MapHooks.actorShadows(light).mode).toBe('classic');
		} finally {
			first();
			last();
		}
		expect(MapHooks.actorShadows(light).mode).toBe('projected');
	});

	it('removes a broken provider without losing the vanilla frame', () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			MapHooks.register({
				actorShadows() {
					throw new Error('test');
				}
			});
			expect(draw(MapHooks.actorShadows(light)).dx).toBe(-0.5);
			expect(draw(MapHooks.actorShadows(light)).dx).toBe(-0.5);
			expect(log).toHaveBeenCalledTimes(1);
		} finally {
			log.mockRestore();
		}
	});
});
