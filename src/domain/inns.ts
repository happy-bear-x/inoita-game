import type { Session } from './session.ts';

export interface InnRestQuote { cost: number; members: string[] }

export function innRestQuote(session: Session): InnRestQuote {
  const party = session.party;
  const members = party ? party.livingIds : (session.hero && session.hero.player.health > 0 ? ['player'] : []);
  const level = session.hero?.level ?? 1;
  return { cost: members.length * level, members };
}

export function payForInnRest(session: Session, quote: InnRestQuote): void {
  session.atomic(() => {
    session.spendMoney(quote.cost);
    restAtInn(session, quote);
  }, ['coins', 'hero', 'party']);
}

export function restAtInn(session: Session, quote: InnRestQuote): void {
  for (const id of quote.members) {
    if (id === 'player') {
      const hero = session.hero;
      if (hero && hero.player.health > 0) { hero.setHealth(hero.player.maxHealth); hero.setMana(hero.player.maxMana); }
      continue;
    }
    const member = session.party?.get(id);
    if (member && member.player.health > 0) { member.setHealth(member.player.maxHealth); member.setMana(member.player.maxMana); }
  }
}
