import { describe, it, expect, vi } from 'vitest';
import MapHooks from 'Renderer/MapHooks.js';
import { defaults, project } from 'Renderer/ActorShadows.js';

const light = { direction: new Float32Array([1, -2, 0]) };
const flat = [0, 0, 0, 0];
const draw = (frame, x = 0, cell = flat) => project(frame, [x, 0, 3], 3, cell);
const projected = (mapLight, points) => ({ ...defaults(mapLight, points), mode: 'projected' });

describe('actor shadows', () => {
	it('leaves stock shadows untouched with no hook registered', () => {
		expect(defaults(light).mode).toBe('classic');
		expect(MapHooks.actorShadows(light)).toBeNull();
	});

	it('projects away from vanilla light and anchors to ground at actor height', () => {
		const remove = MapHooks.register({ actorShadows: () => ({ mode: 'projected' }) });
		try {
			const frame = MapHooks.actorShadows(light);
			expect(frame.mode).toBe('projected');
			expect(draw(frame)).toMatchObject({ dx: -0.5, altitude: 3, lift: 0, opacity: 0.6, color: [0, 0, 0] });
			expect(draw(frame, 0, [0, 1, 2, 3])).toMatchObject({ slopeX: 1, slopeZ: 2 });
			expect(draw(MapHooks.actorShadows({ direction: [-1, -0.01, 0] })).dx).toBe(2.5);
			for (const direction of [undefined, [0, -1, 0], [1, 1, 0], [NaN, -1, 0]]) {
				expect(draw(MapHooks.actorShadows({ direction }))).toBeNull();
			}
		} finally {
			remove();
		}
	});

	it('uses the live ground ambient term unless an explicit shadow tint wins', () => {
		const map = { ...light, ambient: [0.5, 0.25, 0], diffuse: [1, 1, 1], env: [1, 0.5, 0.25] };
		expect(defaults(map).color).toEqual([0.5, 0.125, 0]);
		const remove = MapHooks.register({
			light: () => ({ ambient: [0, 0.25, 0.75] }),
			actorShadows: () => ({ mode: 'projected', opacity: 0.6 })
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
				mode: 'projected',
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
		const frame = projected(light);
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

	it('groups nearby bulbs, rejects faint sources and caps the strongest distinct directions', () => {
		const lamp = (x, z, strength = 1) => ({ world: [0.5 + x, -5, 0.5 + z], radius: 8, strength });
		const native = [lamp(-2, 0), lamp(-2, 0.1, 0.95), lamp(0, 2, 0.8), lamp(2, 0, 0.7), lamp(0, -2, 0.6)];
		const base = MapHooks.register({ actorShadows: () => ({ mode: 'projected' }) });
		try {
			expect(MapHooks.actorShadows(null, native).maxShadows).toBe(1);
			expect(draw(MapHooks.actorShadows(null, native)).next).toBeUndefined();
			const enable = MapHooks.register({ actorShadows: () => ({ maxShadows: 3 }) });
			const frame = MapHooks.actorShadows(null, native);
			enable();
			expect(draw(MapHooks.actorShadows(null, native)).next).toBeUndefined();
			expect(frame.maxShadows).toBe(3);
			const first = draw(frame);
			expect(first.dx).toBe(1);
			expect(first.next.dz).toBe(-1);
			expect(first.next.next.dx).toBe(-1);
			expect(first.next.next.next).toBeUndefined();
			expect(first.opacity).toBeLessThan(0.525);
			expect(first.opacity).toBeGreaterThan(first.next.opacity);
			expect(draw({ ...frame, points: [lamp(2, 0), lamp(0, 2, 0.05)] }).next).toBeUndefined();
			const off = MapHooks.register({ actorShadows: () => ({ maxShadows: 2 }) });
			const invalid = MapHooks.register({ actorShadows: () => ({ maxShadows: 2.5 }) });
			try {
				const two = draw(MapHooks.actorShadows(null, native));
				expect(two.next).toBeDefined();
				expect(two.next.next).toBeUndefined();
			} finally {
				invalid();
				off();
			}
		} finally {
			base();
		}
	});

	it('preserves both lamps through a tie and honors a reduced cap immediately', () => {
		const frame = projected(null);
		frame.maxShadows = 2;
		frame.points = [
			{ world: [-1.5, -5, 0.5], radius: 8, strength: 0.8 },
			{ world: [2.5, -5, 0.5], radius: 8, strength: 0.79 }
		];
		const sample = (tick, previous) => project({ ...frame, tick }, [0, 0, 3], 3, flat, previous);
		const a = sample(0);
		frame.points.reverse();
		frame.points[0].strength = 0.81;
		const b = sample(16, a);
		expect([b.dx, b.next.dx]).toEqual([1, -1]);
		frame.maxShadows = 1;
		expect(sample(32, b).next).toBeUndefined();
	});

	it('keeps near ties stable, then fades between opposite lights within one slot', () => {
		const frame = projected(light);
		frame.maxShadows = 1;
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
		expect(start.next).toBeUndefined();
		expect(start.outgoing.dx).toBe(1);
		const mid = sample(132, start);
		expect(mid.opacity).toBeLessThan(0.1);
		const end = sample(240, mid);
		expect(end.outgoing).toBeUndefined();
		expect(end.dx).toBe(-1);
		expect(end.opacity).toBeCloseTo(0.525);
		expect(sample(900, first).outgoing).toBeUndefined();
	});

	it('merges by field, snapshots RGB, handles invalid input and restores vanilla on disposal', () => {
		const color = [0.1, 0.2, 0.3];
		const hook = { actorShadows: vi.fn(() => ({ color, opacity: 0.5, length: 2, mode: 'projected' })) };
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
			expect(MapHooks.actorShadows(light).mode).toBe('projected');
		} finally {
			first();
			last();
		}
		expect(MapHooks.actorShadows(light)).toBeNull();
	});

	it('removes a broken provider without losing other hooks or the vanilla frame', () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const keep = MapHooks.register({ actorShadows: () => ({ mode: 'projected' }) });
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
			keep();
			log.mockRestore();
		}
		expect(MapHooks.actorShadows(light)).toBeNull();
	});
});
