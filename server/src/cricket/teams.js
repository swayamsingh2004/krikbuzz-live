// Fictional franchises and players for the always-live demo match.
// `bowlers` lists who bowls (6 options so the rotation never paints itself
// into a corner); `keeper` is used for stumpings.

export const DEMO_TEAMS = {
  MUM: {
    code: 'MUM',
    name: 'Mumbai Monsoons',
    short: 'MUM',
    color: '#2563eb',
    players: [
      'Arjun Mehra',
      'Kabir Rao',
      'Vihaan Desai',
      'Rohan Kulkarni',
      'Ishaan Pillai',
      'Aditya Naik (wk)',
      'Samar Bhatt',
      'Neel Joshi',
      'Tanmay Kher',
      'Yash Patil',
      'Omkar Sawant',
    ],
    keeper: 'Aditya Naik (wk)',
    bowlers: ['Omkar Sawant', 'Yash Patil', 'Tanmay Kher', 'Neel Joshi', 'Samar Bhatt', 'Ishaan Pillai'],
  },
  BLR: {
    code: 'BLR',
    name: 'Bengaluru Blasters',
    short: 'BLR',
    color: '#dc2626',
    players: [
      'Dev Hegde',
      'Karthik Shetty',
      'Pranav Gowda',
      'Rahul Iyer',
      'Siddharth Rai',
      'Manav Bhat (wk)',
      'Nikhil Kamath',
      'Varun Acharya',
      'Akash Murthy',
      'Chirag Nayak',
      'Suraj Poojary',
    ],
    keeper: 'Manav Bhat (wk)',
    bowlers: ['Suraj Poojary', 'Chirag Nayak', 'Akash Murthy', 'Varun Acharya', 'Nikhil Kamath', 'Siddharth Rai'],
  },
};
