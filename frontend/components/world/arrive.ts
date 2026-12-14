const ARRIVE_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

export function playArrival(scope: ParentNode = document, lead = 40) {
  if (typeof window === "undefined") return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const parts = Array.from(scope.querySelectorAll<HTMLElement>("[data-arrive]")).filter((el) => el.getBoundingClientRect().height > 0);
  parts.forEach((el, i) =>
    el.animate(
      reduced ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(0.75rem)" }, { opacity: 1, transform: "none" }],
      { duration: reduced ? 200 : 440, delay: lead + i * 50, easing: ARRIVE_EASE, fill: "backwards" },
    ),
  );
}
