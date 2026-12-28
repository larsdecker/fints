/**
 * The first 32 bits of the fractional part of the sines (RFC 1321, section 3.4).
 */
const CONSTANTS = Array.from({ length: 64 }, (_, index) => Math.floor(Math.abs(Math.sin(index + 1)) * 2 ** 32));
const SHIFTS = [
    [7, 12, 17, 22],
    [5, 9, 14, 20],
    [4, 11, 16, 23],
    [6, 10, 15, 21],
];

/**
 * The hash mt940-js used for the ids of transactions. It is MD5 with a mistake: The last block contains the length of the
 * remaining input instead of the total one, so the result differs from MD5 for inputs of 64 characters and more.
 * It must stay like this, as applications may have stored the ids. Only supports single byte characters.
 */
export function hashTransaction(input: string): string {
    const length = input.length;
    // Padded by one bit and the length in bits to a multiple of 16 words.
    const words = new Array<number>((((length + 8) >> 6) + 1) * 16).fill(0);
    for (let i = 0; i < length; i++) {
        words[i >> 2] |= (input.charCodeAt(i) & 0xff) << ((i % 4) * 8);
    }
    words[length >> 2] |= 0x80 << ((length % 4) * 8);
    words[words.length - 2] = (length % 64) * 8;

    let state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
    for (let offset = 0; offset < words.length; offset += 16) {
        let [a, b, c, d] = state;
        for (let i = 0; i < 64; i++) {
            const round = i >> 4;
            const mixed = [(b & c) | (~b & d), (d & b) | (~d & c), b ^ c ^ d, c ^ (b | ~d)][round];
            const index = [i, 5 * i + 1, 3 * i + 5, 7 * i][round] % 16;
            const sum = (a + mixed + CONSTANTS[i] + words[offset + index]) | 0;
            const shift = SHIFTS[round][i % 4];
            [a, d, c, b] = [d, c, b, (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0];
        }
        state = [state[0] + a, state[1] + b, state[2] + c, state[3] + d].map((value) => value | 0);
    }
    return state
        .flatMap((value) => [0, 8, 16, 24].map((shift) => (value >>> shift) & 0xff))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
}
