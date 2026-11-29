// Owns the Web Audio routing for a media element.
//
// A media element can be wrapped in a MediaElementSourceNode at most once for
// the lifetime of the document, and once wrapped its audio is routed exclusively
// through the graph (it no longer plays directly to the output). Re-calling
// createMediaElementSource on the same element - even after AudioContext.close()
// - throws InvalidStateError, so the context + source are stored against the DOM
// node and reused for every track played through that element. The graph is only
// torn down once the element itself is discarded (audio/video mode swap, playlist
// cleared, component unmount).

const graphs = new WeakMap();

/**
 * Return the persistent audio graph for a media element, creating it on first
 * use. The source is connected to the destination exactly once, so repeated
 * track switches never stack destination connections (which would multiply
 * volume and leak analyser nodes).
 */
export function getOrCreateAudioGraph(media) {
  let graph = graphs.get(media);
  if (graph) return graph;

  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;

  const ctx = new Ctor();
  let source;
  try {
    source = ctx.createMediaElementSource(media);
  } catch {
    // The element was already wrapped (should not happen via this manager).
    ctx.close().catch(() => {});
    return graphs.get(media) || null;
  }

  // Single, persistent connection to the speakers. Visualizers tap the source
  // separately via their own analyser graph and do not re-connect destination.
  source.connect(ctx.destination);

  graph = { ctx, source };
  graphs.set(media, graph);
  return graph;
}

/**
 * Resume a (possibly suspended) context. Browsers start contexts suspended until
 * a user gesture; the autoplay flag / play interaction lets us resume here.
 */
export async function resumeAudioGraph(graph) {
  if (graph && graph.ctx.state === 'suspended') {
    try {
      await graph.ctx.resume();
    } catch {
      // Context may be closing; ignore.
    }
  }
}

/**
 * Permanently tear down the graph for a discarded media element. Safe to call
 * with an element that never had a graph. The element must not be reused after
 * this, since a new source cannot be created for it.
 */
export async function closeAudioGraph(media) {
  const graph = media && graphs.get(media);
  if (!graph) return;
  graphs.delete(media);
  try {
    graph.source.disconnect();
  } catch {
    // already disconnected
  }
  try {
    await graph.ctx.close();
  } catch {
    // already closed
  }
}
