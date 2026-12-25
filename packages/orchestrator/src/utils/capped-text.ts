/** The most text one tool result puts in front of the model, about 7,500 tokens. */
const MAX_CHARS = 30_000;

/** Collects text of any length and keeps only its start and its end. */
export class CappedText {
  private head = '';
  private tail = '';
  private length = 0;
  private readonly half: number;

  /** `hint` tells the model how to get what was cut. */
  constructor(private readonly hint: string, maxChars = MAX_CHARS) {
    this.half = Math.floor(maxChars / 2);
  }

  add(text: string): this {
    this.length += text.length;
    const room = this.half - this.head.length;
    this.head += text.slice(0, room);
    this.tail = (this.tail + text.slice(room)).slice(-this.half);
    return this;
  }

  toString(): string {
    const cut = this.length - this.head.length - this.tail.length;
    if (cut <= 0) return this.head + this.tail;
    return `${this.head}\n\n[${cut} characters cut here. ${this.hint}]\n\n${this.tail}`;
  }
}

/** `share` is how many texts have to fit in one result. */
export function capText(text: string, hint: string, share = 1): string {
  return new CappedText(hint, MAX_CHARS / share).add(text).toString();
}
