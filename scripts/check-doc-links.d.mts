export interface LinkProblem {
  rel: string
  line: number
  target: string
  why: string
}
export interface PendingImage {
  rel: string
  line: number
  target: string
}
/** The anchor a heading gets on GitHub and in most Markdown viewers. */
export function slug(heading: string): string
/** Every Markdown page of the project itself, as paths from the repository root. */
export function pages(): string[]
/** Checks one page. Returns its broken links and the screenshots it waits for. */
export function checkPage(
  rel: string,
  options?: { strictImages?: boolean },
): { problems: LinkProblem[]; pending: PendingImage[] }
