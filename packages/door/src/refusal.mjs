/** The door says no, in words of its own. */
export class Refused extends Error {}
/** Of a size that whoever asked can do something about. */
export class TooLarge extends Refused {}
export const refuse = (why) => {
  throw new Refused(why)
}
export const tooLarge = (why) => {
  throw new TooLarge(why)
}
