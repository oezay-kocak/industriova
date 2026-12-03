import markings from "./v1-markings.json";

export function V1Marking({ text, face }: { text: string; face: keyof typeof markings }) {
  const { cell, height, alphabet, glyphs } = markings[face];
  const characters = Array.from(text.toUpperCase());
  if (characters.some((character) => !alphabet.includes(character))) return <span>{text}</span>;
  const base = "/assets/v1/marking-" + face;
  const maskImage = 'image-set(url("' + base + '.png") 1x, url("' + base + '@2x.png") 2x)';
  const maskSize = cell * alphabet.length + "px " + height + "px";
  return <span className="v1-marking" style={{ height }}>
    <span className="engraving-text">{text}</span>
    {characters.map((char, index) => <span className="v1-marking-glyph" aria-hidden="true" key={index}
      style={{ width: (glyphs as Record<string, number>)[char], maskImage, maskSize, maskPosition: -cell * alphabet.indexOf(char) + "px 0" }} />)}
  </span>;
}
