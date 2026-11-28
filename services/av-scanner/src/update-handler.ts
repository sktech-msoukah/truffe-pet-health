// Placeholder entry point (T028) so that scripts/bundle.ts and the image build have a target.
// The definitions updater (freshclam, S3 sync, manifest.json, DefinitionsAgeHours) is implemented by T031.
export const handler = (_event: unknown): Promise<void> =>
  Promise.reject(new Error('av-scanner update-handler: not implemented (T031)'));
