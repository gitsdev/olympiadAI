// Generated (branded) blog covers live under this folder of the blog-images
// bucket. Client-safe, so the blog page can tell them apart from photos.

export const GENERATED_COVER_FOLDER = "covers";

/** True for covers made by renderCoverImage (they already show the title, so no caption overlay). */
export function isGeneratedCover(url: string | null | undefined): boolean {
  return Boolean(url && url.includes(`/blog-images/${GENERATED_COVER_FOLDER}/`));
}
