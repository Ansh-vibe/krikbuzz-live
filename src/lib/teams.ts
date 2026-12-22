// Fictional teams and players for the always-live demo match.
export const HOME_TEAM = 'Kanpur Kings';
export const AWAY_TEAM = 'Lucknow Lions';

export const HOME_XI = [
  'Arjun Rathore', 'Vikram Sethi', 'Rohan Malhotra', 'Kabir Anand', 'Dev Chauhan',
  'Nikhil Verma', 'Sameer Qureshi', 'Tarun Bisht', 'Ishaan Kapoor', 'Rahul Negi', 'Manav Tyagi',
];
export const AWAY_XI = [
  'Aditya Rao', 'Farhan Sheikh', 'Kunal Desai', 'Yash Thakur', 'Pranav Iyer',
  'Sahil Mehta', 'Ritesh Pal', 'Varun Gill', 'Ankit Saxena', 'Deepak Yadav', 'Suraj Pandey',
];

export function battingOrder(innings: number): string[] {
  return innings === 1 ? HOME_XI : AWAY_XI;
}
export function bowlingOrder(innings: number): string[] {
  return innings === 1 ? AWAY_XI : HOME_XI;
}
export function battingTeam(innings: number): string {
  return innings === 1 ? HOME_TEAM : AWAY_TEAM;
}
export function bowlingTeam(innings: number): string {
  return innings === 1 ? AWAY_TEAM : HOME_TEAM;
}
/** Rotate five bowlers so nobody bowls consecutive overs. */
export function bowlerForOver(innings: number, over: number): string {
  const xi = bowlingOrder(innings);
  const rotation = [10, 9, 8, 7, 6];
  return xi[rotation[(over - 1) % rotation.length]];
}
