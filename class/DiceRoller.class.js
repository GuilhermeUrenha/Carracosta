const MAX_LENGTH = 200;
const MAX_DICE = 100;
const MAX_SIDES = 1_000_000;

// Rolls and calculates expressions such as "2d6 + 3" or "(1d20 + 5) * 2".
module.exports = class DiceRoller {
  position = 0;
  rolls = [];

  constructor(text) {
    if (text.length > MAX_LENGTH) throw new Error(`Maximum of ${MAX_LENGTH} characters.`);

    this.expression = text
      .toLowerCase()
      .replace(/\s+/g, '')
      .replace(/([-+*/^])\1+/g, '$1');

    const invalid = this.expression.match(/[^\dd()+\-*/^]/u);
    if (invalid) throw new Error(`Unexpected \`'${invalid[0]}'\`.`);

    this.tokens = this.expression.match(/[\dd]+|[()+\-*/^]/g) ?? [];
  }

  static roll(text) {
    const roller = new DiceRoller(text);
    const total = roller.sum();
    if (roller.next_token) roller.fail();

    return { total, expression: roller.expression, rolls: roller.rolls };
  }

  get next_token() {
    return this.tokens[this.position];
  }

  take(...options) {
    if (options.includes(this.next_token)) return this.tokens[this.position++];
  }

  fail() {
    throw new Error(this.next_token ? `Unexpected \`'${this.next_token}'\`.` : 'Unexpected end.');
  }

  sum() {
    let total = this.product();
    let operator;

    while (operator = this.take('+', '-')) {
      const value = this.product();
      total = operator === '+' ? total + value : total - value;
    }

    return total;
  }

  product() {
    let total = this.signed();
    let operator;

    while (operator = this.take('*', '/')) {
      const value = this.signed();
      total = operator === '*' ? total * value : total / value;
    }

    return total;
  }

  signed() {
    const sign = this.take('+', '-');
    if (!sign) return this.power();
    return sign === '-' ? -this.signed() : this.signed();
  }

  power() {
    const base = this.value();
    return this.take('^') ? base ** this.signed() : base;
  }

  value() {
    if (this.take('(')) {
      const total = this.sum();
      if (!this.take(')')) this.fail();
      return total;
    }

    if (!/^[\dd]/.test(this.next_token ?? '')) this.fail();

    const token = this.tokens[this.position++];
    return token.includes('d') ? this.dice(token) : Number(token);
  }

  dice(token) {
    const [count, sides, ...extra] = token.split('d').map(number => Number(number || 1));
    if (extra.length || !sides) throw new Error(`Invalid Dice \`'${token}'\`.`);
    if (this.rolls.length + count > MAX_DICE) throw new Error(`Maximum of ${MAX_DICE} dice.`);
    if (sides > MAX_SIDES) throw new Error(`Maximum of ${MAX_SIDES} sides.`);

    const rolls = Array.from({ length: count }, () => Math.floor(Math.random() * sides) + 1);
    this.rolls.push(...rolls);
    return rolls.reduce((total, roll) => total + roll, 0);
  }
}
