# Fabric Erase2d

Fabric bindings for erase2d.
Uses `PencilBrush` for the drawing interaction.

## Caveat

Fabric has clipping limitations that must be worked around in order to support erasing.
I decided not to hack into fabric using prototype mutation to avoid coupling.

This means that an object's clip path is subject to change by `ClippingGroup` when erasing is committed.
It will replace an exiting clip path with `new ClippingGroup([existingClipPath])` if it didn't already so you can expect clip paths to change after their object was erased for the first time.
This has an advantage as well. It allows to clip an object with a number of clip paths simply by adding them to the clipping group so it can be used regardless of erasing.
Best practice might be to use `ClippingGroup` for every clip path. This will keep your object changes to a minimum.

In case you wish to remove the existing clip path but not affect erasing:

```typescript
// check if the object was erased
object.clipPath instanceof ClippingGroup
  ? object.clipPath.remove(
      object.clipPath.item(0) /** the existing clip path is first */
    )
  : delete object.clipPath;
```

### Type Caveat

The `erasable` property is added by this module.
In case typescript fails to augment fabric, update your `tsconfig.ts`:

```json
  ...
  "compilerOptions": {
    "types": ["node_modules/@erase2d/fabric/types"]
  }
```

## Quick Start

```bash
npm i fabric @erase2d/fabric --save
```

```typescript
import { EraserBrush, ClippingGroup } from '@erase2d/fabric';
import { Circle } from 'fabric';

const circle = new Circle({ radius: 50, erasable: true });
canvas.add(circle);

const eraser = new EraserBrush(canvas);
eraser.width = 30;

eraser.on('start', (e) => {
  // inform something
});

eraser.on('end', async (e) => {
  // prevent from committing erasing to the tree
  e.preventDefault();

  const { path, targets } = e.detail;
  const isErased = targets.includes(circle);

  // commit erasing manually
  const pathPerObjectMap = await eraser.commit({ path, targets });

  const committedEraser = circle.clipPath instanceof ClippingGroup;
});

canvas.freeDrawingBrush = eraser;
canvas.isDrawingMode = true;
```

### Removing fully-erased objects safely

Erasing is committed asynchronously while transparency detection rasterizes
objects offscreen. Doing both ad-hoc (e.g. directly in the `end` handler)
races the two operations and leaves worker requests without cancelation.
`ErasePipeline` makes the whole `commit → transparency detection → removal`
flow **serial and cancelable** per canvas:

```typescript
import { ErasePipeline, EraserBrush } from '@erase2d/fabric';

const pipeline = new ErasePipeline(canvas);

eraser.on('start', () => pipeline.cancel()); // a new stroke supersedes old work
eraser.on('end', (e) => {
  e.preventDefault(); // the pipeline owns the commit
  const { path, targets } = e.detail;
  pipeline.run({
    targets,
    // commit is atomic: it applies all targets or rejects leaving none mutated
    commit: (signal) => eraser.commit({ path, targets }, signal),
    // optional: route detection through your own (worker) checker
    check: (object, signal) => isTransparent(object, worker, { signal }),
  });
});

// switching tools / unmounting:
pipeline.cancel();  // abort pending detections; stale results never remove
pipeline.dispose(); // also mark the pipeline unusable
```

Guarantees:

- chains run one at a time, so a detection never snapshots a clipping state
  that is still being committed;
- `cancel()` (new stroke, tool switch, unmount) invalidates every chain that
  has not removed anything yet — late worker replies are ignored;
- a terminated or unresponsive worker falls back to a main-thread scan
  (configurable timeout, see `isTransparent`) instead of hanging forever;
- a failed commit removes nothing, so objects are never left half-erased.

Refer to the [example app](../app/pages/index.tsx) for in depth usage.

## Sponsors

<table>
  <tr>
    <td>
      <a
        href="https://rembg.com/?utm_source=erase2d&utm_medium=github_readme&utm_campaign=sponsorship"
      >
        <img
          width="120px"
          height="120px"
          alt="RemBG.com Logo"
          src="https://github.com/user-attachments/assets/25433a27-5758-4c02-8375-649acde37556"
        />
      </a>
    </td>
    <td>
      <b>RemBG Background Remover API</b>
      <br />
      <a
        href="https://www.rembg.com/?utm_source=erase2d&utm_medium=github_readme&utm_campaign=sponsorship"
        >https://www.rembg.com</a
      >
      <br />
      <p width="200px">
        Accurate and affordable background remover API - from 1,90$ per mo
        <br />
      </p>
    </td>
  </tr>
</table>

## Migrating from fabric@5

The logic has been reworked from the bottom.
`Eraser` has been removed in favor of the leaner `ClippingGroup`.
Replacing the `type` in your data should be enough.

https://github.com/ShaMan123/erase2d/blob/4c9657f8e2d6c20e7274f49a8f8e6d907f9e02e6/src/fabric/ClippingGroup.ts#L11

```diff
- type: 'eraser'
+ type: 'clipping'
```

## Dev

The build command will build [`src`](./src) and copy [`core`](../core/dist) into [`dist`](./dist).

For the rest, see the main [`README`](../../README.md).
