const anchor = (x, y) => ({ x, y });

const palettes = {
  moss: ['#5c866e', '#85aa83', '#416553'],
  gold: ['#cd9545', '#ecbb68', '#966437'],
  clay: ['#bb6553', '#e38e70', '#894739'],
  slate: ['#687e92', '#96aabd', '#4a6175'],
};

function hold(id, x, y, width, height, angle, type, palette, permissions) {
  const isMatch = permissions === 'match';
  const handX = isMatch ? 5 : 0;
  return {
    id, position: { x, y }, size: { width, height }, rotation: angle, type, palette: palettes[palette],
    handAnchors: { left: anchor(-handX, 0), right: anchor(handX, 0) },
    footAnchors: { left: anchor(0, -2), right: anchor(0, -2) },
    allowHands: permissions !== 'foot', allowFeet: permissions === 'foot' || permissions === 'both',
    allowMatch: isMatch, extensions: {},
  };
}

export const TEST_WALL = {
  initialPose: { position: { x: 168, y: 128 }, rotation: 0 },
  initialHolds: { leftHand: 'H01', rightHand: 'H02', leftFoot: 'F01', rightFoot: 'F02' },
  holds: [
    hold('H01', 137, 96, 15, 10, -12, 'jug', 'moss', 'hand'),
    hold('H02', 199, 96, 17, 11, 15, 'jug', 'moss', 'hand'),
    hold('H03', 145, 81, 14, 9, 10, 'crimp', 'clay', 'hand'),
    hold('H04', 191, 81, 14, 9, -14, 'crimp', 'clay', 'hand'),
    hold('M01', 168, 85, 24, 12, -6, 'rail', 'gold', 'match'),
    hold('F01', 150, 151, 13, 9, -12, 'foothold', 'slate', 'foot'),
    hold('F02', 186, 151, 13, 9, 10, 'foothold', 'slate', 'foot'),
    hold('F03', 140, 139, 12, 8, 14, 'foothold', 'slate', 'foot'),
    hold('F04', 196, 139, 12, 8, -14, 'foothold', 'slate', 'foot'),
    hold('H05', 101, 72, 19, 11, -13, 'sloper', 'clay', 'hand'),
    hold('H06', 235, 65, 17, 13, 14, 'sloper', 'clay', 'hand'),
    hold('H07', 184, 56, 13, 11, -11, 'jug', 'moss', 'hand'),
    hold('H08', 151, 53, 11, 9, 17, 'crimp', 'clay', 'hand'),
    hold('F05', 110, 158, 13, 9, 10, 'foothold', 'slate', 'foot'),
    hold('F06', 224, 160, 14, 8, -14, 'foothold', 'slate', 'foot'),
    hold('X01', 77, 118, 16, 10, -10, 'edge', 'gold', 'both'),
    hold('X02', 259, 112, 18, 11, 18, 'edge', 'gold', 'both'),
  ],
};
