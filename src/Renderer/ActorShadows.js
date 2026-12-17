/**
 * Frame settings and a single dominant light per actor. World Y points down.
 * Keep this independent of the sprite files and any particular map hook.
 */
const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;
const vector = v =>
	(Array.isArray(v) || ArrayBuffer.isView(v)) &&
	v.length === 3 &&
	Number.isFinite(v[0]) &&
	Number.isFinite(v[1]) &&
	Number.isFinite(v[2]);

function directional(toward, strength = 1) {
	if (!vector(toward) || toward[1] >= 0 || !unit(strength)) {
		return null;
	}
	return { toward: Array.from(toward), strength };
}

// Match the indirect term in Ground.fs after map lighting hooks. This is
// a transmission factor, so a dark receiver cannot be brightened by a shadow.
function environmentColor(light) {
	const env = vector(light?.env) ? light.env : null;
	const ambient = vector(light?.ambient) ? light.ambient : null;
	const clamp = v => Math.max(0, Math.min(1, v));
	return [0, 1, 2].map(i => {
		const sky = clamp(env?.[i] ?? 1);
		return ambient ? clamp(ambient[i]) * sky : env ? sky : 0;
	});
}

export function defaults(light) {
	return {
		mode: 'projected',
		color: environmentColor(light),
		opacity: 0.6,
		length: 1,
		directional: directional(light?.direction),
		points: []
	};
}

// Snapshot validated data once. No mod callbacks or references in the actor loop.
export function override(base, value) {
	if (!value || typeof value !== 'object') {
		return base;
	}
	const { mode, color, opacity, length, directional: sun, points } = value;
	const next = { ...base };
	if (['projected', 'classic', 'off'].includes(mode)) {
		next.mode = mode;
	}
	if (vector(color) && Array.from(color).every(unit)) {
		next.color = Array.from(color);
	}
	if (unit(opacity)) {
		next.opacity = opacity;
	}
	if (Number.isFinite(length) && length > 0 && length <= 4) {
		next.length = length;
	}
	if (sun === null) {
		next.directional = null;
	} else if (sun) {
		next.directional = directional(sun.toward, sun.strength) ?? base.directional;
	}
	if (Array.isArray(points) && points.length <= 16) {
		const valid = [];
		for (const point of points) {
			const { world, radius, strength = 1 } = point ?? {};
			if (!vector(world) || !Number.isFinite(radius) || radius <= 0 || !unit(strength)) {
				return next;
			}
			valid.push({ world: Array.from(world), radius, strength });
		}
		next.points = valid;
	}
	return next;
}

// A small lead prevents flicker near a tie. Identify lamps by world position,
// since the mod may reorder its visible sources between frames.
const FADE_MS = 200;

// A ceiling light directly above the actor cannot project a silhouette.
// Prefer a usable neighbour before falling back to the contact shadow.
// This only changes selection, never the chosen source's opacity.
function projectionWeight(x, z, height) {
	if (height <= 0) return 0;
	return Math.min(1, Math.max(0, (Math.hypot(x, z) / height - 0.04) / 0.21));
}

export function project(settings, position, altitude, cell, previous) {
	const tick = settings.tick;
	if (previous && !(tick >= previous.tick && tick - previous.tick < 300)) {
		previous = null;
	}
	const { directional: sun, points, length, color, opacity } = settings;
	let strength = sun?.strength ?? 0;
	let source = null;
	let dx = sun?.toward[0] ?? 0;
	let dz = sun?.toward[2] ?? 0;
	let height = -(sun?.toward[1] ?? 0);
	let rank = strength * projectionWeight(dx, dz, height) * (previous?.source === null ? 1.1 : 1);

	for (const point of points) {
		const h = -altitude - point.world[1];
		if (h <= 0) {
			continue;
		}
		const x = point.world[0] - (position[0] + 0.5);
		const z = point.world[2] - (position[1] + 0.5);
		const power = point.strength * (1 - (x * x + h * h + z * z) / (point.radius * point.radius));
		const last = previous?.source;
		const same = last && last[0] === point.world[0] && last[1] === point.world[1] && last[2] === point.world[2];
		const score = power * (same ? 1.1 : 1);
		if (score <= rank) continue;
		const projected = score * projectionWeight(x, z, h);
		if (projected > rank) {
			source = point.world;
			rank = projected;
			strength = power;
			height = h;
			dx = x;
			dz = z;
		}
	}

	const horizontal = Math.hypot(dx, dz);
	// No usable light or directly overhead: retain the original contact shadow.
	if (strength <= 0 || horizontal <= height * 0.04) {
		return null;
	}
	const scale = -Math.min(length / height, 2.5 / horizontal);
	// Tangent to the bilinear GAT surface at the feet.
	const u = position[0] + 0.5 - Math.floor(position[0] + 0.5);
	const v = position[1] + 0.5 - Math.floor(position[1] + 0.5);
	const twist = cell[3] - cell[2] - cell[1] + cell[0];
	const cast = {
		source,
		tick,
		dx: dx * scale,
		dz: dz * scale,
		altitude,
		lift: position[2] - altitude,
		slopeX: cell[1] - cell[0] + twist * v,
		slopeZ: cell[2] - cell[0] + twist * u,
		color,
		opacity: opacity * strength
	};
	if (!previous) return cast;

	// Fade two silhouettes rather than rotating a shadow through an unlit
	// direction. Only one extra instance is needed during a handover.
	const cosine =
		(previous.dx * cast.dx + previous.dz * cast.dz) /
		(Math.hypot(previous.dx, previous.dz) * Math.hypot(cast.dx, cast.dz));
	let fade = previous.fade;
	if (cosine < 0.94 || Math.hypot(previous.dx - cast.dx, previous.dz - cast.dz) > 0.45) {
		const old = previous.from?.opacity > previous.opacity ? previous.from : previous;
		fade = { start: tick, dx: old.dx, dz: old.dz, opacity: previous.opacity + (previous.from?.opacity ?? 0) };
	}
	if (fade && tick - fade.start < FADE_MS) {
		const t = (tick - fade.start) / FADE_MS;
		const mix = t * t * (3 - 2 * t);
		cast.fade = fade;
		cast.from = { dx: fade.dx, dz: fade.dz, opacity: fade.opacity * (1 - mix) };
		cast.opacity *= mix;
	}
	return cast;
}
