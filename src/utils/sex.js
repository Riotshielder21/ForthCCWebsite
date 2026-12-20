export const SEX_OPTIONS = [
  ['male', 'Male'],
  ['female', 'Female'],
  ['other', 'Other'],
  ['prefer-not-to-say', 'Prefer not to say']
];

export const isSexOption = (answer) => SEX_OPTIONS.some(([value]) => value === answer);
