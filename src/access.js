const db = require('./db');

// Room-level authorization. A child may only touch rooms assigned to them in
// user_rooms; an admin may touch any room. This is what stops one child from
// changing a sibling's lights or wake-up routine.

function userOwnsRoom(userId, roomId) {
  return !!db
    .prepare('SELECT 1 FROM user_rooms WHERE user_id = ? AND hue_room_id = ?')
    .get(userId, roomId);
}

function canAccessRoom(user, roomId) {
  return user.role === 'admin' || userOwnsRoom(user.id, roomId);
}

module.exports = { userOwnsRoom, canAccessRoom };
