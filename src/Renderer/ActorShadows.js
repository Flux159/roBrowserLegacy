/**
 * Frame settings and bounded directional shadows per actor. World Y points down.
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

export function defaults(light, points = []) {
	return {
		mode: 'projected',
		color: environmentColor(light),
		opacity: 0.6,
		length: 1,
		directional: directional(light?.direction),
		maxShadows: 3,
		points
	};
}

// Snapshot validated data once. No mod callbacks or references in the actor loop.
export function override(base, value) {
	if (!value || typeof value !== 'object') {
		return base;
	}
	const { mode, color, opacity, length, maxShadows, directional: sun, points } = value;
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
	if (Number.isInteger(maxShadows) && maxShadows >= 1 && maxShadows <= 3) next.maxShadows = maxShadows;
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

const FADE_MS = 200;
const sameDirection = (a, b) => a.ux * b.ux + a.uz * b.uz > 0.94;
const sameSource = (a, b) => a === b || (a && b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);

// Rank before grouping so a chandelier contributes its strongest bulb
// regardless of input order. Near-vertical lights yield to usable neighbours.
function select(settings, position, altitude, prior) {
	const candidates = [];
	function add(source, x, z, h, strength) {
		if (!(strength > 0 && h > 0)) return;
		const distance = Math.hypot(x, z);
		if (distance <= 0.04 * h) return;
		const weight = Math.min(1, (distance / h - 0.04) / 0.21);
		const incumbent = prior.findIndex(old => !old.leaving && sameSource(source, old.source));
		const score = strength * weight;
		const rank = score * (incumbent === 0 ? 1.1 : incumbent > 0 ? 1.05 : 1);
		const scale = -Math.min(settings.length / h, 2.5 / distance);
		candidates.push({
			source,
			dx: x * scale,
			dz: z * scale,
			ux: x / distance,
			uz: z / distance,
			score,
			rank,
			strength
		});
	}
	const sun = settings.directional;
	if (sun) add(null, sun.toward[0], sun.toward[2], -sun.toward[1], sun.strength);
	for (const point of settings.points) {
		const h = -altitude - point.world[1];
		if (h <= 0 || h >= point.radius) continue;
		const x = point.world[0] - (position[0] + 0.5);
		const z = point.world[2] - (position[1] + 0.5);
		const power = point.strength * (1 - (x * x + h * h + z * z) / (point.radius * point.radius));
		add(point.world, x, z, h, power);
	}
	candidates.sort((a, b) => b.rank - a.rank);
	const selected = [];
	let total = 0;
	for (const item of candidates) {
		if (item.score < candidates[0].score * 0.2 || selected.some(other => sameDirection(item, other))) continue;
		// Feather the weakest directions at the selection threshold.
		const weight = selected.length ? Math.min(1, (item.score / candidates[0].score - 0.2) * 5) : 1;
		item.opacity = settings.opacity * item.strength * weight;
		total += weight;
		selected.push(item);
		if (selected.length === settings.maxShadows) break;
	}
	for (const item of selected) item.opacity /= Math.sqrt(total);
	return selected;
}

function ease(t) {
	return t * t * (3 - 2 * t);
}

// Match by bearing, not list order. A spare slot permits a full crossfade.
// When all slots are occupied, fade the old direction out in its own slot
// before bringing in its replacement. Never draw more than the requested cap.
function blend(selected, prior, tick, limit) {
	const entering = [];
	for (const item of selected) {
		const index = prior.findIndex(old => sameDirection(old, item));
		if (index < 0) {
			entering.push(item);
			continue;
		}
		const old = prior.splice(index, 1)[0];
		item.start = old.start;
		item.swap = old.swap;
		// Track changes in grouped lamps without popping the shadow length
		// or its share of darkness as another direction enters or leaves.
		const follow = 1 - Math.exp(-(tick - old.tick) / 55);
		if (old.start === undefined) item.opacity = old.opacity + (item.opacity - old.opacity) * follow;
		if (!sameSource(item.source, old.source) || old.tracking) {
			item.dx = old.dx + (item.dx - old.dx) * follow;
			item.dz = old.dz + (item.dz - old.dz) * follow;
			item.tracking = true;
		}
	}
	for (const item of entering) {
		item.start = tick;
		if (prior.length > limit - selected.length) {
			const old = prior.shift();
			const draw = old.outgoing ?? old;
			item.swap = { dx: draw.dx, dz: draw.dz, opacity: draw.opacity };
		}
	}
	for (const item of selected) {
		if (item.start === undefined) continue;
		const t = (tick - item.start) / FADE_MS;
		if (t >= 1) {
			item.start = undefined;
			item.swap = undefined;
			continue;
		}
		if (item.swap && t < 0.5) {
			item.outgoing = { ...item.swap, opacity: item.swap.opacity * (1 - ease(t * 2)) };
			item.opacity = 0;
		} else item.opacity *= ease(item.swap ? t * 2 - 1 : t);
	}
	for (const old of prior) {
		if (selected.length >= limit) break;
		const leaving = old.leaving ?? { start: tick, opacity: old.opacity };
		const t = (tick - leaving.start) / FADE_MS;
		if (t < 1 && leaving.opacity > 0 && !selected.some(item => sameDirection(item, old))) {
			selected.push({
				ux: old.ux,
				uz: old.uz,
				dx: old.dx,
				dz: old.dz,
				leaving,
				opacity: leaving.opacity * (1 - ease(t))
			});
		}
	}
}

export function project(settings, position, altitude, cell, previous) {
	const { tick, color, maxShadows } = settings;
	const prior = [];
	if (previous && tick >= previous.tick && tick - previous.tick < 300) {
		for (let old = previous; old; old = old.next) prior.push(old);
	}
	const selected = select(settings, position, altitude, prior);
	if (!selected.length) return null;
	if (prior.length) blend(selected, prior, tick, maxShadows);
	for (let i = 0; i < selected.length; i++) {
		selected[i].tick = tick;
		if (i) selected[i - 1].next = selected[i];
	}

	// All directions share the same receiver and sprite frame.
	const u = position[0] + 0.5 - Math.floor(position[0] + 0.5);
	const v = position[1] + 0.5 - Math.floor(position[1] + 0.5);
	const twist = cell[3] - cell[2] - cell[1] + cell[0];
	return Object.assign(selected[0], {
		altitude,
		lift: position[2] - altitude,
		slopeX: cell[1] - cell[0] + twist * v,
		slopeZ: cell[2] - cell[0] + twist * u,
		color
	});
}
