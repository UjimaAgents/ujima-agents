/** The most text one tool result puts in front of the model, about 7,500 tokens. */
const MAX_CHARS = 30_000;
const HALF = MAX_CHARS / 2;

/** Collects text of any length and keeps only its start and its end. */
export class CappedText {
  private head = '';
  private tail = '';
  private length = 0;

  /** `hint` tells the model how to get what was cut. */
  constructor(private readonly hint: string) {}

  add(text: string): this {
    this.length += text.length;
    const room = HALF - this.head.length;
    this.head += text.slice(0, room);
    this.tail = (this.tail + text.slice(room)).slice(-HALF);
    return this;
  }

  toString(): string {
    const cut = this.length - this.head.length - this.tail.length;
    if (cut <= 0) return this.head + this.tail;
    return `${this.head}\n\n[${cut} characters cut here. ${this.hint}]\n\n${this.tail}`;
  }
}

export function capText(text: string, hint: string): string {
  return new CappedText(hint).add(text).toString();
}
