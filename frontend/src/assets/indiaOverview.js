// The boundary file can be supplied separately after its publication review.
const layers = import.meta.env
  ? import.meta.glob("./indiaOverview.json", { eager: true, import: "default" })
  : {};
export default layers["./indiaOverview.json"] ?? null;
