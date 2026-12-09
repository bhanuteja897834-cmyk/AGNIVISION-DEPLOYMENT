import { createElement } from "react";

export default function BaselineUnavailable({ reason, className, children }) {
  return createElement("div", { className, role: "status" },
    createElement("strong", null, "Historical baseline unavailable"),
    createElement("p", null, reason),
    children,
  );
}
