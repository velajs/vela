import { VelaFactory, type Type, type VelaApplication } from '@velajs/vela';

/** A Worker entry that reports a bootstrap failure as JSON instead of an opaque 500. */
export function serve(root: Type): ExportedHandler {
  let application: Promise<VelaApplication> | undefined;
  return {
    async fetch(request) {
      try {
        application ??= VelaFactory.create(root);
        return await (await application).fetch(request);
      } catch (error) {
        const { name, message } = error instanceof Error ? error : new Error(String(error));
        return Response.json({ name, message }, { status: 500 });
      }
    },
  };
}
