export const ACTIONS = Object.freeze({
  Idle: '地面待机', StartClimb: '起步上墙', LeftHandReach: '左手出手', RightHandReach: '右手出手',
  LeftFootMove: '左脚换点', RightFootMove: '右脚换点', WeightShift: '重心转移', BodyLean: '身体倾斜',
  Match: '双手合点', LockOff: '静态锁定', Hang: '悬挂', Fall: '掉落', Reset: '重置',
});

export const LIMB_ACTION = {
  leftHand: 'LeftHandReach', rightHand: 'RightHandReach', leftFoot: 'LeftFootMove', rightFoot: 'RightFootMove',
};

export class StateMachine {
  phase = 'ground';
  action = 'Idle';
  time = 0;

  enter(phase, action) {
    this.phase = phase;
    this.set(action);
  }

  set(action, seconds = 0) {
    if (!Object.hasOwn(ACTIONS, action)) throw new Error(`Unknown action: ${action}`);
    this.action = action;
    this.time = seconds;
  }

  step(dt, contacts) {
    this.time = Math.max(0, this.time - dt);
    if (this.phase === 'wall' && this.time === 0 && Object.keys(contacts.pending).length === 0) {
      // LockOff is also the ordinary supported stance after a transient action.
      this.action = contacts.handCount > 0 && contacts.handCount === contacts.count ? 'Hang' : 'LockOff';
    }
  }
}
