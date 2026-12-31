import { ask, type Engine, removeSession } from './engine.ts';
import { markOf, markPulled, removePulledImage } from './pulled-images.ts';

/** What one use of the container engine leaves on this computer, or could leave when it is cut off. */
export interface Trace {
  session: string;
  /** Images that were not here before. */
  images: string[];
  /** Everything else is gone, so only these images are left. */
  ended: boolean;
}

/**
 * Removes the containers and networks of a session, and the images that it downloaded unless they are kept. Never an
 * image that the person uses as well. Returns what is still here, or null.
 */
export async function removeTrace(engine: Engine, trace: Trace, keep_images: boolean): Promise<Trace | null> {
  const ended = await removeSession(engine, trace.session);
  const images: string[] = [];
  for (const image of trace.images) {
    // The engine also finishes a download when nobody is left to note that the image is ours.
    if (!trace.ended && (await isHere(engine, image))) await markPulled(engine, image);
    const ours = await isHere(engine, markOf(image));
    if (ours && (keep_images || (await removePulledImage(engine, image)) === 'in_use')) images.push(image);
  }
  return ended && images.length === 0 ? null : { session: trace.session, images, ended };
}

export async function isHere(engine: Engine, image: string): Promise<boolean> {
  return (await ask(engine.file, ['image', 'inspect', '--format', '{{.Id}}', image], engine.env)).code === 0;
}
