const paths = {
  star: 'M12 2v20M2 12h20M5 5l14 14M5 19L19 5',
  sparkle: 'M12 2c0 6-4 10-10 10 6 0 10 4 10 10 0-6 4-10 10-10-6 0-10-4-10-10Z',
  arrow: 'M5 19 19 5M6 5h13v13',
  back: 'M21 12H3m8-8-8 8 8 8',
};

export function Mark({ kind = 'star' }: { kind?: keyof typeof paths }) {
  return (
    <svg aria-hidden="true" focusable="false" width="1em" height="1em" viewBox="0 0 24 24"
      fill={kind === 'sparkle' ? 'currentColor' : 'none'} stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: '-0.1em' }}>
      <path d={paths[kind]} />
    </svg>
  );
}
