export const maxNoteLength = 100_000;

// Keep the exported Markdown self-contained. Only embedded images are displayed,
// so importing a note never contacts an external host.
export const embeddedImage = /!\[([^\[\]\r\n]*)\]\((data:image\/(?:svg\+xml|png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2})\)/g;

export function nextImageId(text: string, images: Map<string, string>) {
  let number = images.size + 1;
  while (text.includes(`[图${number}]`) || images.has(`图${number}`)) number++;
  return `图${number}`;
}

export function editableNote(notes: string) {
  const images = new Map<string, string>();
  const text = notes.replace(embeddedImage, (_, alt, src) => {
    const id = nextImageId(notes, images);
    images.set(id, src);
    return `![${alt}][${id}]`;
  });
  return { text, images };
}

export function expandNote(text: string, images: Map<string, string>) {
  return text.replace(/!\[([^\[\]\r\n]*)\]\[(图\d+)\]/g, (match, alt, id) => {
    const src = images.get(id);
    return src ? `![${alt}](${src})` : match;
  });
}
