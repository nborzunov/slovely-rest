export function pronounsInstruction(pronouns: string | null): string {
  const value = pronouns ?? "they";
  return `The learner uses ${value} pronouns; apply the corresponding Slovenian gender and agreement when context refers to the learner.`;
}
