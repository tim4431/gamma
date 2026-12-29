// What a package asks each person for (its manifest's `permissions`, name →
// reason) beside what this account answered (`grants`). A missing answer is
// not a no: Gamma asks when the package is turned on.
const asks = (item) => Object.keys(item?.permissions || {});

export const unanswered = (item) => asks(item).filter((name) => item.grants?.[name] === undefined);

// What one release asks for and another did not.
export const added = (next, before) => asks(next).filter((name) => !asks(before).includes(name));

// Its answers are under Options once somebody has turned the package on.
export const answerable = (item) => !item.missing && !item.incompatible && !!item.revision && asks(item).length > 0;

// The enabled packages the chat's assistant can use, and what each can do.
export const chatOffers = (enabled) => enabled.map(({ id, name, icon, actions }) => ({
  id, name, icon, actions: actions.filter((action) => action.chat).map(({ id, title, chat }) => ({ id, title, changes: chat.changes })),
})).filter((offer) => offer.actions.length);
