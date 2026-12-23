/**
 * Did the reader do this, or did the page?
 *
 * A page script can dispatch any mouse or keyboard event it likes, and one that
 * starts a translation spends the reader's API key on text the page chose and
 * then reads the answer out of its own DOM. `isTrusted` is the browser's word
 * that an event came from a person.
 *
 * Passed in rather than read in place only so the jsdom tests, which can make
 * no trusted event, can stand in for a person. A web page cannot reach the
 * options of a content script, and nothing in the build passes one.
 */
export type UserEventCheck = (event: Event) => boolean;

export const isUserEvent: UserEventCheck = (event) => event.isTrusted;
