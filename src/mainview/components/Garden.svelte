<!--
@component
A faint bed of Upkeep's sprout marks along the bottom of the list, always there: at a few percent it competes with
nothing, and rows paint over it where the list reaches it (owner, 2026-12-01). It sits behind the list (z-index -1 inside the list's isolated wrap), so rows and the bottom cover paint over it. Sizes follow
the garden's own box, not the window, so an open side pane does not crowd the bed: under 900 px wide the four small
plants drop out, and under 640 px wide or 360 px tall the bed and its soil hide. Each plant is the real mark at a few
percent, its leaf vein filled at half that strength instead of cut out, which at this strength would read as a hard
slit. Drawn with fill-opacity, not CSS opacity, so the software renderer paints no layer per plant.
-->
<script lang="ts">
	import { MARK_PATH, MARK_TRANSFORM, MARK_VEIN, MARK_VIEWBOX } from "../lib/brand";

	type Plant = { width: number; right: number; strength: number; mirrored: boolean; sink: number; small: boolean };

	// Right to left, the big four first and the small four after, which drop out on a narrow list. Width in cqmin of
	// the garden, right edge and sink in percent; sink buries the stem's round end below the edge. The order is fixed
	// so the bed looks the same every time it appears.
	const PLANTS: Array<Plant> = [
		{ width: 50, right: -3, strength: 0.032, mirrored: false, sink: 4, small: false },
		{ width: 30, right: 16, strength: 0.026, mirrored: true, sink: 3, small: false },
		{ width: 20, right: 30, strength: 0.022, mirrored: false, sink: 2, small: false },
		{ width: 36, right: 44, strength: 0.02, mirrored: true, sink: 4, small: false },
		{ width: 14, right: 60, strength: 0.018, mirrored: false, sink: 1, small: true },
		{ width: 24, right: 70, strength: 0.02, mirrored: true, sink: 3, small: true },
		{ width: 12, right: 84, strength: 0.015, mirrored: false, sink: 1, small: true },
		{ width: 18, right: 92, strength: 0.017, mirrored: true, sink: 2, small: true },
	];
</script>

<div class="garden" data-testid="garden" aria-hidden="true">
	<div class="soil"></div>
	{#each PLANTS as p, i (i)}
		<svg
			class="plant"
			class:small={p.small}
			viewBox={MARK_VIEWBOX}
			style:width="{p.width}cqmin"
			style:right="{p.right}%"
			style:bottom="-{p.sink}%"
			style:transform={p.mirrored ? "scaleX(-1)" : undefined}
			><g transform={MARK_TRANSFORM}
				><path d={MARK_PATH} fill="currentColor" fill-rule="evenodd" fill-opacity={p.strength} /><path
					d={MARK_VEIN}
					fill="currentColor"
					fill-opacity={p.strength / 2}
				/></g
			></svg
		>
	{/each}
</div>

<style>
	.garden {
		position: absolute;
		inset: 0;
		z-index: -1;
		overflow: hidden;
		pointer-events: none;
		color: var(--leaf);
		container: garden / size;
	}
	.soil {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 18%;
		background: linear-gradient(to top, var(--soil), transparent);
		border-top: 1px solid var(--soil-line);
	}
	.plant {
		position: absolute;
		height: auto;
		overflow: visible;
		margin-bottom: -6cqmin;
	}
	@container garden (max-width: 899px) {
		.small {
			display: none;
		}
	}
	@container garden (max-width: 639px) or (max-height: 359px) {
		.plant,
		.soil {
			display: none;
		}
	}
</style>
