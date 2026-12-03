// Entry fixture of the AppFunction tests (T013): never bundled (bundling disabled in unit tests).
export const handler = (): Promise<{ statusCode: number }> => Promise.resolve({ statusCode: 200 });
