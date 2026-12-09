import { useEffect, useRef } from "react";

/**
 * Renders the mantra and positions the caret at the end, once mounted. Doing
 * this in an effect keeps the caret correct even after hydration replaces the
 * server-rendered nodes.
 */
export function Quote({ text }: { text: string }) {
  const ref = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const element = ref.current;
    const node = element?.firstChild;
    if (!element || !node) return;

    const range = document.createRange();
    range.setStart(node, text.length);
    range.collapse(true);

    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, [text]);

  return (
    <h1
      ref={ref}
      data-length={text.length}
      data-quote={text}
      id="quote"
      className="font-extrabold break-words text-4xl sm:text-5xl lg:text-6xl xl:text-7xl 2xl:text-8xl 2xl:pr-50"
    >
      {text}
    </h1>
  );
}
