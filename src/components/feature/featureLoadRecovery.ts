// Dropping the app's rejected promise does not clear the document's module registry.
export function requiresPageReload(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return (error instanceof Error && error.name === "ChunkLoadError")
    || /does not provide an export named|failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|loading (?:css )?chunk .* failed|unable to preload css for/i.test(message);
}

export function reloadFeaturePage(): void {
  window.location.reload();
}
