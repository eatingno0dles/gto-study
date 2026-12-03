import { RANKS, SUIT_SYMBOLS, parseCards, rankOf, suitOf, type Card } from '../poker/cards'

export function PlayingCard({ card, dim, lit }: { card: Card; dim?: boolean; lit?: boolean }) {
  const suit = suitOf(card)
  return (
    <span
      className={`pcard suit-${suit}${dim ? ' dim' : ''}${lit ? ' lit' : ''}`}
      aria-label={`${RANKS[rankOf(card)]} of ${['clubs', 'diamonds', 'hearts', 'spades'][suit]}`}
    >
      <span className="r">{RANKS[rankOf(card)]}</span>
      <span className="s">{SUIT_SYMBOLS[suit]}</span>
    </span>
  )
}

export function CardBack() {
  return <span className="pcard back" aria-label="face-down card" />
}

/** A row of cards, from Card numbers or a string such as "AsKd". */
export function Cards({
  cards,
  size,
  lit,
  dim,
}: {
  cards: readonly Card[] | string
  size?: 'sm' | 'lg'
  lit?: readonly Card[]
  dim?: readonly Card[]
}) {
  const list = typeof cards === 'string' ? parseCards(cards) : cards
  return (
    <span className={`cards${size ? ` cards-${size}` : ''}`}>
      {list.map((c) => (
        <PlayingCard key={c} card={c} lit={lit?.includes(c)} dim={dim?.includes(c)} />
      ))}
    </span>
  )
}
