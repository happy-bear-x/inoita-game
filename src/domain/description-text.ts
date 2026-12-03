export interface DescriptionTextPart { text: string; color?: string }

export function plainDescription(parts: readonly DescriptionTextPart[]): string {
  return parts.map(part => part.text).join('');
}
