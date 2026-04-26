#!/usr/bin/env python3
"""
extract_qa.py
~~~~~~~~~~~~~
Uses the Claude API (via the local .venv) to scan the process heat transfer
textbook and extract additional question–answer pairs from solved examples.

The script operates in two modes:

  list    - Print every Example heading found in the markdown file, together
            with the first few lines of each example, so a human can quickly
            decide which ones to include.

  extract - Feed each example section to Claude and ask it to produce a
            structured JSON record with question, answer type, answer value
            and metadata.  Results are appended to data/questions.json.

Usage (from the project root, with .venv activated):
    python extractor/extract_qa.py list    --input Textbooks/process-heat-transfer-serth-lestina.md
    python extractor/extract_qa.py extract --input Textbooks/process-heat-transfer-serth-lestina.md \
                                           --output data/questions.json \
                                           --start-id 27
"""

import argparse
import json
import os
import re
import sys
import textwrap
from pathlib import Path

import anthropic

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

EXAMPLE_PATTERN = re.compile(
    r'^#{1,4}\s+(Example\s+\d+\.\d+(?:\.\d+)?(?:\s*\([a-zA-Z0-9]+\))?)',
    re.MULTILINE,
)


def split_into_examples(text: str) -> list[dict]:
    """Return a list of dicts {title, start_line, content} for every Example."""
    lines = text.splitlines(keepends=True)
    examples = []

    # Build a fast line-number lookup for the regex matches
    # (join text back for regex, then recover line numbers)
    matches = list(EXAMPLE_PATTERN.finditer(text))

    for i, m in enumerate(matches):
        title = m.group(1).strip()
        start_offset = m.start()
        end_offset = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        content = text[start_offset:end_offset]

        # Count line number
        start_line = text[:start_offset].count('\n') + 1

        examples.append({
            'title': title,
            'start_line': start_line,
            'content': content[:4000],  # cap at ~4k chars to stay within context
        })

    return examples


# ---------------------------------------------------------------------------
# Extraction prompt
# ---------------------------------------------------------------------------

SYSTEM_PROMPT = textwrap.dedent("""\
    You are an expert in engineering heat transfer. You will be given the
    text of a solved example from the textbook "Process Heat Transfer" by
    Serth & Lestina.

    Your task is to decide whether the example contains a clear, stand-alone
    answer that a large-language model could be tested against in a benchmark.

    An answer qualifies if it is EITHER:
      (a) a single numerical value with a physical unit that can be compared
          within a relative tolerance, OR
      (b) a simple yes/no or true/false answer to a well-defined question.

    If the example does NOT contain such an answer (e.g. it is purely
    derivational, involves lookup tables that aren't given, or produces a
    complicated multi-step result without a single clear final answer), return:
      {"include": false}

    If the example DOES qualify, return a JSON object (no markdown fences)
    with the following fields:
      include      : true
      example      : string  – e.g. "Example 3.5"
      topic        : string  – concise description of the physical concept
      question     : string  – a self-contained question that gives all
                               necessary numerical data from the problem
                               statement (do NOT omit key numbers)
      answerType   : "numerical" | "boolean"
      answerValue  : number (for numerical) | true/false (for boolean)
      answerUnit   : string or null
      tolerance    : number (relative fraction, e.g. 0.03) or null
      explanation  : string  – one-sentence derivation of the answer
      difficulty   : "easy" | "medium" | "hard"
      tags         : list of strings

    Return ONLY the JSON object, nothing else.
""")


def extract_example(client: anthropic.Anthropic, example: dict, model: str) -> dict | None:
    """Call Claude to extract a Q&A pair from one example section."""
    response = client.messages.create(
        model=model,
        max_tokens=1024,
        system=SYSTEM_PROMPT,
        messages=[
            {
                'role': 'user',
                'content': example['content'],
            }
        ],
    )
    raw = response.content[0].text.strip()

    # Strip optional markdown fences
    raw = re.sub(r'^```(?:json)?\s*', '', raw)
    raw = re.sub(r'\s*```$', '', raw)

    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        print(f"  WARNING: Could not parse JSON for {example['title']}: {exc}", file=sys.stderr)
        return None

    if not data.get('include'):
        return None

    return data


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def cmd_list(args):
    text = Path(args.input).read_text(encoding='utf-8')
    examples = split_into_examples(text)
    print(f"Found {len(examples)} example sections.\n")
    for ex in examples:
        preview = ex['content'].split('\n')[2:5]
        print(f"Line {ex['start_line']:>6}  {ex['title']}")
        for line in preview:
            if line.strip():
                print(f"          {line.rstrip()[:100]}")
        print()


def cmd_extract(args):
    api_key = os.environ.get('ANTHROPIC_API_KEY')
    if not api_key:
        sys.exit('ERROR: ANTHROPIC_API_KEY environment variable not set.')

    client = anthropic.Anthropic(api_key=api_key)
    model = args.model

    text = Path(args.input).read_text(encoding='utf-8')
    examples = split_into_examples(text)
    print(f"Found {len(examples)} example sections. Extracting …", file=sys.stderr)

    output_path = Path(args.output)
    existing: list[dict] = []
    if output_path.exists():
        existing = json.loads(output_path.read_text())

    existing_examples = {e.get('example') for e in existing}
    next_id = args.start_id

    new_records = []
    for ex in examples:
        if ex['title'] in existing_examples:
            print(f"  SKIP  {ex['title']} (already in output)", file=sys.stderr)
            continue

        print(f"  extracting {ex['title']} …", file=sys.stderr)
        result = extract_example(client, ex, model)
        if result is None:
            print(f"    -> not suitable", file=sys.stderr)
            continue

        record = {
            'id': next_id,
            'example': result.get('example', ex['title']),
            'chapter': int(re.search(r'(\d+)\.', ex['title']).group(1)),
            'sourceFile': args.input,
            'sourceLine': ex['start_line'],
            'topic': result.get('topic', ''),
            'question': result.get('question', ''),
            'answerType': result.get('answerType', 'numerical'),
            'answer': {
                'value': result.get('answerValue'),
                'unit': result.get('answerUnit'),
                'tolerance': result.get('tolerance'),
                'explanation': result.get('explanation', ''),
            },
            'difficulty': result.get('difficulty', 'medium'),
            'tags': result.get('tags', []),
        }
        new_records.append(record)
        next_id += 1
        print(f"    -> added (id={record['id']})", file=sys.stderr)

    all_records = existing + new_records
    output_path.write_text(json.dumps(all_records, indent=2, ensure_ascii=False))
    print(f"\nWrote {len(all_records)} records to {output_path}", file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(
        description='Extract Q&A pairs from Serth & Lestina textbook examples'
    )
    sub = parser.add_subparsers(dest='command', required=True)

    p_list = sub.add_parser('list', help='List all example sections found in the markdown file')
    p_list.add_argument(
        '--input',
        default='../Textbooks/process-heat-transfer-serth-lestina.md',
        help='Path to the textbook markdown file',
    )

    p_extract = sub.add_parser('extract', help='Extract Q&A pairs using Claude API')
    p_extract.add_argument(
        '--input',
        default='../Textbooks/process-heat-transfer-serth-lestina.md',
    )
    p_extract.add_argument('--output', default='../data/questions.json')
    p_extract.add_argument('--start-id', type=int, default=27)
    p_extract.add_argument('--model', default='claude-sonnet-4-6')

    args = parser.parse_args()

    if args.command == 'list':
        cmd_list(args)
    elif args.command == 'extract':
        cmd_extract(args)


if __name__ == '__main__':
    main()
