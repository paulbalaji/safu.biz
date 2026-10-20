const unsafePresentationCharacter = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const unsafePresentationCharacters = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

export function isSafePresentationText(value: string) {
  return !unsafePresentationCharacter.test(value);
}

/** Keep a bounded file name visible without changing the file's contents. */
export function displayFileName(value: string, maximumCodeUnits: number) {
  return value.slice(0, maximumCodeUnits).replace(unsafePresentationCharacters, (character) =>
    character
      .split("")
      .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
      .join(""),
  );
}
