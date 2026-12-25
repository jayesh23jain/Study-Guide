/**
 * Seed data for Phase 1:
 * - 3 sample problems (one array, one string, one stack)
 * - 3 linked easier problems (hidden until Phase 7 offers them)
 *
 * Each problem has fixed tests and a reference solution that will run
 * ONLY inside a browser Web Worker in Phase 2+ (never on the server).
 */

export const EASIER_SAMPLE_PROBLEMS = [
  {
    slug: 'contains-duplicate',
    title: 'Contains Duplicate',
    difficulty: 'Easy',
    source: 'sample',
    isEasierProblem: true,
    verificationStatus: 'verified',
    concepts: ['Arrays', 'Hash Set'],
    functionName: 'containsDuplicate',
    params: [{ name: 'nums', type: 'int[]' }],
    returnType: 'boolean',
    anyOrder: false,
    statement:
      'Given an integer array `nums`, return `true` if any value appears at least twice in the array, and return `false` if every element is distinct.',
    starterCode: `function containsDuplicate(nums) {\n  // Write your solution here\n}\n`,
    constraints: [
      {
        param: 'nums',
        description: '1 <= nums.length <= 10^5',
        minLength: 1,
        maxLength: 100000,
      },
      {
        param: 'nums',
        description: '-10^9 <= nums[i] <= 10^9',
        min: -1000000000,
        max: 1000000000,
      },
    ],
    tests: [
      {
        input: { nums: [1, 2, 3, 1] },
        expected: true,
        isExample: true,
        explanation: 'The value 1 appears at indices 0 and 3.',
      },
      {
        input: { nums: [1, 2, 3, 4] },
        expected: false,
        isExample: true,
        explanation: 'Every element in the array is distinct.',
      },
      {
        input: { nums: [7] },
        expected: false,
        isExample: false,
      },
      {
        input: { nums: [-5, 0, 5, -5] },
        expected: true,
        isExample: false,
      },
      {
        input: { nums: [1, 1, 1, 3, 3, 4, 3, 2, 4, 2] },
        expected: true,
        isExample: false,
      },
    ],
    referenceSolution: `function containsDuplicate(nums) {
  const seen = new Set();
  for (const num of nums) {
    if (seen.has(num)) return true;
    seen.add(num);
  }
  return false;
}`,
  },
  {
    slug: 'reverse-string',
    title: 'Reverse String',
    difficulty: 'Easy',
    source: 'sample',
    isEasierProblem: true,
    verificationStatus: 'verified',
    concepts: ['Strings', 'Two Pointers'],
    functionName: 'reverseString',
    params: [{ name: 's', type: 'string' }],
    returnType: 'string',
    anyOrder: false,
    statement:
      'Given a string `s`, return a new string with the characters of `s` in reverse order.',
    starterCode: `function reverseString(s) {\n  // Write your solution here\n}\n`,
    constraints: [
      {
        param: 's',
        description: '0 <= s.length <= 10^5',
        minLength: 0,
        maxLength: 100000,
      },
    ],
    tests: [
      {
        input: { s: 'hello' },
        expected: 'olleh',
        isExample: true,
        explanation: 'Reversing "hello" produces "olleh".',
      },
      {
        input: { s: 'Hannah' },
        expected: 'hannaH',
        isExample: true,
        explanation: 'Character casing is preserved in reverse order.',
      },
      {
        input: { s: '' },
        expected: '',
        isExample: false,
      },
      {
        input: { s: 'a' },
        expected: 'a',
        isExample: false,
      },
      {
        input: { s: 'race car' },
        expected: 'rac ecar',
        isExample: false,
      },
    ],
    referenceSolution: `function reverseString(s) {
  const chars = s.split('');
  let left = 0;
  let right = chars.length - 1;
  while (left < right) {
    const temp = chars[left];
    chars[left] = chars[right];
    chars[right] = temp;
    left++;
    right--;
  }
  return chars.join('');
}`,
  },
  {
    slug: 'balanced-round-brackets',
    title: 'Balanced Round Brackets',
    difficulty: 'Easy',
    source: 'sample',
    isEasierProblem: true,
    verificationStatus: 'verified',
    concepts: ['Stack', 'Strings'],
    functionName: 'isBalancedParens',
    params: [{ name: 's', type: 'string' }],
    returnType: 'boolean',
    anyOrder: false,
    statement:
      'Given a string `s` containing only the characters `"("` and `")"`, return `true` if every opening bracket has a matching closing bracket in the correct order, and `false` otherwise.',
    starterCode: `function isBalancedParens(s) {\n  // Write your solution here\n}\n`,
    constraints: [
      {
        param: 's',
        description: '0 <= s.length <= 10^4',
        minLength: 0,
        maxLength: 10000,
      },
      {
        param: 's',
        description: 's consists only of "(" and ")" characters',
      },
    ],
    tests: [
      {
        input: { s: '(())()' },
        expected: true,
        isExample: true,
        explanation: 'Every "(" is closed in the proper order.',
      },
      {
        input: { s: ')(()' },
        expected: false,
        isExample: true,
        explanation: 'Starts with a closing bracket before any opening bracket.',
      },
      {
        input: { s: '' },
        expected: true,
        isExample: false,
      },
      {
        input: { s: '(((' },
        expected: false,
        isExample: false,
      },
      {
        input: { s: '(()(()))' },
        expected: true,
        isExample: false,
      },
    ],
    referenceSolution: `function isBalancedParens(s) {
  let open = 0;
  for (const ch of s) {
    if (ch === '(') {
      open++;
    } else if (ch === ')') {
      if (open === 0) return false;
      open--;
    } else {
      return false;
    }
  }
  return open === 0;
}`,
  },
];

export const MAIN_SAMPLE_PROBLEMS = [
  {
    slug: 'two-sum',
    title: 'Two Sum',
    difficulty: 'Easy',
    source: 'sample',
    isEasierProblem: false,
    verificationStatus: 'verified',
    concepts: ['Arrays', 'Hash Map'],
    easierSlug: 'contains-duplicate',
    functionName: 'twoSum',
    params: [
      { name: 'nums', type: 'int[]' },
      { name: 'target', type: 'int' },
    ],
    returnType: 'int[]',
    anyOrder: true,
    statement:
      'Given an array of integers `nums` and an integer `target`, return the indices of the two numbers such that they add up to `target`.\n\nYou may assume that each input has exactly one solution, and you may not use the same element twice. You can return the answer in any order.',
    starterCode: `function twoSum(nums, target) {\n  // Write your solution here\n}\n`,
    constraints: [
      {
        param: 'nums',
        description: '2 <= nums.length <= 10^4',
        minLength: 2,
        maxLength: 10000,
      },
      {
        param: 'nums',
        description: '-10^9 <= nums[i] <= 10^9',
        min: -1000000000,
        max: 1000000000,
      },
      {
        param: 'target',
        description: '-10^9 <= target <= 10^9',
        min: -1000000000,
        max: 1000000000,
      },
      {
        param: '',
        description: 'Only one valid answer exists for each input',
      },
    ],
    tests: [
      {
        input: { nums: [2, 7, 11, 15], target: 9 },
        expected: [0, 1],
        isExample: true,
        explanation: 'Because nums[0] + nums[1] == 9, we return [0, 1].',
      },
      {
        input: { nums: [3, 2, 4], target: 6 },
        expected: [1, 2],
        isExample: true,
        explanation: 'nums[1] + nums[2] == 2 + 4 == 6.',
      },
      {
        input: { nums: [3, 3], target: 6 },
        expected: [0, 1],
        isExample: false,
      },
      {
        input: { nums: [-3, 4, 3, 90], target: 0 },
        expected: [0, 2],
        isExample: false,
      },
      {
        input: { nums: [1, 5, 8, 12, 20], target: 28 },
        expected: [2, 4],
        isExample: false,
      },
    ],
    referenceSolution: `function twoSum(nums, target) {
  const indexByValue = new Map();
  for (let i = 0; i < nums.length; i++) {
    const complement = target - nums[i];
    if (indexByValue.has(complement)) {
      return [indexByValue.get(complement), i];
    }
    indexByValue.set(nums[i], i);
  }
  return [];
}`,
  },
  {
    slug: 'valid-palindrome',
    title: 'Valid Palindrome',
    difficulty: 'Easy',
    source: 'sample',
    isEasierProblem: false,
    verificationStatus: 'verified',
    concepts: ['Strings', 'Two Pointers'],
    easierSlug: 'reverse-string',
    functionName: 'isPalindrome',
    params: [{ name: 's', type: 'string' }],
    returnType: 'boolean',
    anyOrder: false,
    statement:
      'A phrase is a palindrome if, after converting all uppercase letters into lowercase letters and removing all non-alphanumeric characters, it reads the same forward and backward. Alphanumeric characters include letters and numbers.\n\nGiven a string `s`, return `true` if it is a palindrome, or `false` otherwise.',
    starterCode: `function isPalindrome(s) {\n  // Write your solution here\n}\n`,
    constraints: [
      {
        param: 's',
        description: '1 <= s.length <= 2 * 10^5',
        minLength: 1,
        maxLength: 200000,
      },
      {
        param: 's',
        description: 's consists only of printable ASCII characters',
      },
    ],
    tests: [
      {
        input: { s: 'A man, a plan, a canal: Panama' },
        expected: true,
        isExample: true,
        explanation: '"amanaplanacanalpanama" is a palindrome.',
      },
      {
        input: { s: 'race a car' },
        expected: false,
        isExample: true,
        explanation: '"raceacar" is not a palindrome.',
      },
      {
        input: { s: ' ' },
        expected: true,
        isExample: true,
        explanation: 'After removing non-alphanumeric chars, "" reads the same forward and backward.',
      },
      {
        input: { s: '0P' },
        expected: false,
        isExample: false,
      },
      {
        input: { s: 'Madam, in Eden, I\'m Adam.' },
        expected: true,
        isExample: false,
      },
    ],
    referenceSolution: `function isPalindrome(s) {
  const cleaned = s.toLowerCase().replace(/[^a-z0-9]/g, '');
  let left = 0;
  let right = cleaned.length - 1;
  while (left < right) {
    if (cleaned[left] !== cleaned[right]) return false;
    left++;
    right--;
  }
  return true;
}`,
  },
  {
    slug: 'valid-parentheses',
    title: 'Valid Parentheses',
    difficulty: 'Easy',
    source: 'sample',
    isEasierProblem: false,
    verificationStatus: 'verified',
    concepts: ['Stack', 'Strings'],
    easierSlug: 'balanced-round-brackets',
    functionName: 'isValid',
    params: [{ name: 's', type: 'string' }],
    returnType: 'boolean',
    anyOrder: false,
    statement:
      'Given a string `s` containing just the characters `"("`, `")"`, `"{"`, `"}"`, `"["` and `"]"`, determine if the input string is valid.\n\nAn input string is valid if:\n1. Open brackets must be closed by the same type of brackets.\n2. Open brackets must be closed in the correct order.\n3. Every close bracket has a corresponding open bracket of the same type.',
    starterCode: `function isValid(s) {\n  // Write your solution here\n}\n`,
    constraints: [
      {
        param: 's',
        description: '1 <= s.length <= 10^4',
        minLength: 1,
        maxLength: 10000,
      },
      {
        param: 's',
        description: 's consists of parentheses only: ()[]{}',
      },
    ],
    tests: [
      {
        input: { s: '()[]{}' },
        expected: true,
        isExample: true,
        explanation: 'Each bracket pair opens and closes in valid order.',
      },
      {
        input: { s: '(]' },
        expected: false,
        isExample: true,
        explanation: 'Opening "(" cannot be closed by "]".',
      },
      {
        input: { s: '([])' },
        expected: true,
        isExample: true,
        explanation: 'Nested brackets are closed in LIFO order.',
      },
      {
        input: { s: '([)]' },
        expected: false,
        isExample: false,
      },
      {
        input: { s: '{[]}()' },
        expected: true,
        isExample: false,
      },
    ],
    referenceSolution: `function isValid(s) {
  const matchingOpen = { ')': '(', ']': '[', '}': '{' };
  const stack = [];
  for (const ch of s) {
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push(ch);
    } else {
      if (stack.length === 0 || stack.pop() !== matchingOpen[ch]) {
        return false;
      }
    }
  }
  return stack.length === 0;
}`,
  },
];
