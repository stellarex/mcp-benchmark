'use strict';

/**
 * server.js
 * ---------
 * MCP (Model Context Protocol) server for the Heat Transfer Benchmark.
 *
 * The server exposes four MCP tools that allow a large language model to
 * test itself against solved examples from Serth & Lestina's
 * "Process Heat Transfer":
 *
 *   list_questions    – browse available questions (filterable)
 *   get_question      – retrieve a specific question (without the answer)
 *   get_random_question – retrieve a random question (without the answer)
 *   submit_answer     – submit a candidate answer and receive a pass/fail
 *
 * The server also exposes its own MCP manifest at GET /mcp and processes
 * tool calls at POST /mcp/call.
 *
 * Environment variables:
 *   PORT       – HTTP port (default: 3000)
 *   MONGO_URI  – MongoDB connection string
 *                (default: mongodb://mongo:27017/heat_transfer_benchmark)
 */

const express = require('express');
const mongoose = require('mongoose');
const Question = require('./models/Question');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const PORT = parseInt(process.env.PORT || '3000', 10);
const MONGO_URI =
  process.env.MONGO_URI || 'mongodb://mongo:27017/heat_transfer_benchmark';

// ---------------------------------------------------------------------------
// Tool definitions (MCP manifest)
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: 'list_questions',
    description:
      'List all available benchmark questions with their IDs, example references, topics, answer types, and difficulties. Optionally filter by chapter or difficulty. Returns question metadata only — no answers.',
    inputSchema: {
      type: 'object',
      properties: {
        chapter: {
          type: 'integer',
          description: 'Filter to a specific textbook chapter (1–12).',
        },
        difficulty: {
          type: 'string',
          enum: ['easy', 'medium', 'hard'],
          description: 'Filter by difficulty level.',
        },
        tag: {
          type: 'string',
          description: 'Filter questions that include this tag.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_question',
    description:
      'Retrieve the full question text for a specific question by its numeric ID. The answer is NOT included — use submit_answer to check your solution.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'integer',
          description: 'The unique numeric ID of the question.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_random_question',
    description:
      'Retrieve a random benchmark question. Optionally filter by chapter or difficulty. Returns full question text but NOT the answer.',
    inputSchema: {
      type: 'object',
      properties: {
        chapter: {
          type: 'integer',
          description: 'Restrict the random draw to a specific chapter.',
        },
        difficulty: {
          type: 'string',
          enum: ['easy', 'medium', 'hard'],
          description: 'Restrict the random draw to a specific difficulty.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'submit_answer',
    description:
      'Submit your answer for a question and receive an evaluation. ' +
      'For numerical questions supply a number; for boolean questions supply true or false. ' +
      'Numerical answers are accepted within the pre-defined relative tolerance ' +
      '(e.g. 5 % means |your_answer − correct| / |correct| ≤ 0.05). ' +
      'Returns {correct, feedback, correct_answer, explanation}.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'integer',
          description: 'The numeric ID of the question you are answering.',
        },
        answer: {
          description:
            'Your answer. Provide a number for numerical questions, ' +
            'or a boolean (true/false) for boolean questions.',
        },
      },
      required: ['id', 'answer'],
      additionalProperties: false,
    },
  },
];

// ---------------------------------------------------------------------------
// Tool handlers
// ---------------------------------------------------------------------------

/**
 * Return a sanitised question object (never include answer value/explanation).
 */
function publicQuestion(doc) {
  return {
    id: doc.id,
    example: doc.example,
    chapter: doc.chapter,
    sourceFile: doc.sourceFile,
    sourceLine: doc.sourceLine,
    topic: doc.topic,
    question: doc.question,
    answerType: doc.answerType,
    answerUnit: doc.answer.unit,
    difficulty: doc.difficulty,
    tags: doc.tags,
  };
}

async function toolListQuestions(input) {
  const filter = {};
  if (input.chapter != null) filter.chapter = input.chapter;
  if (input.difficulty) filter.difficulty = input.difficulty;
  if (input.tag) filter.tags = input.tag;

  const docs = await Question.find(filter).sort({ id: 1 }).lean();
  if (docs.length === 0) {
    return { questions: [], total: 0, note: 'No questions matched the given filters.' };
  }

  return {
    total: docs.length,
    questions: docs.map((d) => ({
      id: d.id,
      example: d.example,
      chapter: d.chapter,
      topic: d.topic,
      answerType: d.answerType,
      answerUnit: d.answer.unit,
      difficulty: d.difficulty,
      tags: d.tags,
    })),
  };
}

async function toolGetQuestion(input) {
  const doc = await Question.findOne({ id: input.id }).lean();
  if (!doc) {
    return { error: `Question with id=${input.id} not found.` };
  }
  return publicQuestion(doc);
}

async function toolGetRandomQuestion(input) {
  const filter = {};
  if (input.chapter != null) filter.chapter = input.chapter;
  if (input.difficulty) filter.difficulty = input.difficulty;

  const count = await Question.countDocuments(filter);
  if (count === 0) {
    return { error: 'No questions matched the given filters.' };
  }

  const skip = Math.floor(Math.random() * count);
  const doc = await Question.findOne(filter).skip(skip).lean();
  return publicQuestion(doc);
}

async function toolSubmitAnswer(input) {
  const doc = await Question.findOne({ id: input.id }).lean();
  if (!doc) {
    return { error: `Question with id=${input.id} not found.` };
  }

  const submitted = input.answer;
  const correct = doc.answer.value;
  let isCorrect = false;
  let feedback = '';

  if (doc.answerType === 'numerical') {
    const numSubmitted = Number(submitted);
    if (isNaN(numSubmitted)) {
      return {
        correct: false,
        feedback: 'Invalid answer: expected a number for a numerical question.',
        correct_answer: null,
        explanation: doc.answer.explanation,
      };
    }

    const tol = doc.answer.tolerance ?? 0.05;
    const relErr = Math.abs(numSubmitted - correct) / Math.abs(correct);

    if (relErr <= tol) {
      isCorrect = true;
      feedback = `Correct! Your answer ${numSubmitted} ${doc.answer.unit ?? ''} is within the ${(tol * 100).toFixed(0)} % tolerance of the expected value.`.trim();
    } else {
      feedback = `Incorrect. Your answer ${numSubmitted} ${doc.answer.unit ?? ''} differs from the expected value by ${(relErr * 100).toFixed(1)} % (tolerance is ${(tol * 100).toFixed(0)} %).`.trim();
    }
  } else if (doc.answerType === 'boolean') {
    let boolSubmitted;
    if (typeof submitted === 'boolean') {
      boolSubmitted = submitted;
    } else if (typeof submitted === 'string') {
      const lower = submitted.toLowerCase().trim();
      if (lower === 'true' || lower === 'yes') boolSubmitted = true;
      else if (lower === 'false' || lower === 'no') boolSubmitted = false;
      else {
        return {
          correct: false,
          feedback: 'Invalid answer: expected true/false or yes/no for a boolean question.',
          correct_answer: null,
          explanation: doc.answer.explanation,
        };
      }
    } else {
      return {
        correct: false,
        feedback: 'Invalid answer: expected true/false for a boolean question.',
        correct_answer: null,
        explanation: doc.answer.explanation,
      };
    }

    isCorrect = boolSubmitted === correct;
    feedback = isCorrect
      ? `Correct! The answer is ${correct}.`
      : `Incorrect. The answer is ${correct}.`;
  }

  return {
    correct: isCorrect,
    feedback,
    correct_answer: correct,
    correct_answer_unit: doc.answer.unit ?? null,
    explanation: doc.answer.explanation,
  };
}

// ---------------------------------------------------------------------------
// Express app
// ---------------------------------------------------------------------------

const app = express();
app.use(express.json());

// Health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'heat-transfer-benchmark-mcp' });
});

// MCP manifest
app.get('/mcp', (_req, res) => {
  res.json({
    schema_version: '2024-11-05',
    name: 'heat-transfer-benchmark',
    description:
      'Benchmark server for testing LLMs on process heat transfer problems ' +
      'from Serth & Lestina, "Process Heat Transfer" (2nd ed., 2014). ' +
      'Questions are drawn from solved examples spanning conduction, ' +
      'convection, fins, shell-and-tube exchangers, boiling, and reboilers.',
    tools: TOOLS,
  });
});

// MCP tool dispatch
app.post('/mcp/call', async (req, res) => {
  const { name, input = {} } = req.body ?? {};

  if (!name) {
    return res.status(400).json({ error: 'Missing "name" field in request body.' });
  }

  try {
    let result;
    switch (name) {
      case 'list_questions':
        result = await toolListQuestions(input);
        break;
      case 'get_question':
        result = await toolGetQuestion(input);
        break;
      case 'get_random_question':
        result = await toolGetRandomQuestion(input);
        break;
      case 'submit_answer':
        result = await toolSubmitAnswer(input);
        break;
      default:
        return res.status(404).json({ error: `Unknown tool: ${name}` });
    }

    res.json({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
  } catch (err) {
    console.error(`Error in tool "${name}":`, err);
    res.status(500).json({ error: 'Internal server error', details: err.message });
  }
});

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

async function start() {
  console.log(`Connecting to MongoDB at ${MONGO_URI} …`);
  await mongoose.connect(MONGO_URI, {
    serverSelectionTimeoutMS: 10000,
  });
  console.log('MongoDB connected.');

  app.listen(PORT, () => {
    console.log(`Heat Transfer Benchmark MCP server listening on port ${PORT}`);
    console.log(`  MCP manifest : GET  http://localhost:${PORT}/mcp`);
    console.log(`  Tool call    : POST http://localhost:${PORT}/mcp/call`);
    console.log(`  Health       : GET  http://localhost:${PORT}/health`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
