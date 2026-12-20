import { afterEach, expect, it, vi } from 'vitest';
import MapHooks from 'Renderer/MapHooks.js';

const removers = [];
function add(actorColor, free) {
	removers.push(MapHooks.register({ actorColor, free }));
}
afterEach(() => {
	removers.splice(0).forEach(remove => remove());
	MapHooks.mapFree();
	vi.restoreAllMocks();
});

it('multiplies valid RGB values and never gives out a live position', () => {
	const position = new Float32Array([1, 2, 3]);
	const read = () => MapHooks.actorColor(position, 0, true);
	expect(read()).toBeNull();
	MapHooks.mapReady(null, {});
	add(() => null);
	add(() => [NaN, 1, 1]);
	add(() => [1, -1, 1]);
	add(() => [1, 1]);
	expect(read()).toBeNull();
	const first = vi.fn(() => [0.5, 1, 0.25]);
	add(first);
	add(() => new Float32Array([0.5, 0.25, 1]));
	expect(read()).toEqual([0.25, 0.25, 0.25]);
	const actor = first.mock.calls[0][0];
	expect(actor).toEqual({ position: [1, 2, 3], objecttype: 0, isSelf: true });
	expect(Object.isFrozen(actor)).toBe(true);
	expect(Object.isFrozen(actor.position)).toBe(true);
	position[0] = 4;
	expect(actor.position[0]).toBe(1);
	removers.pop()();
	expect(read()).toEqual([0.5, 1, 0.25]);
	MapHooks.mapFree();
	expect(read()).toBeNull();
});

it('removes a broken hook once without interrupting other mods', () => {
	vi.spyOn(globalThis.console, 'error').mockImplementation(() => {});
	MapHooks.mapReady(null, {});
	const free = vi.fn();
	add(() => {
		throw new Error('test');
	}, free);
	add(actor => (actor.isSelf ? null : [0.5, 1, 1]));
	for (let i = 0; i < 2; i++) expect(MapHooks.actorColor([1, 2, 3], 5, false)).toEqual([0.5, 1, 1]);
	expect(free).toHaveBeenCalledTimes(1);
});
