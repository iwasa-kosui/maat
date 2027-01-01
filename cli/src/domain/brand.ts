declare const brandKey: unique symbol;

export type Brand<Base, Name> = Base & { readonly [brandKey]: Name };
