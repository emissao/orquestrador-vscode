'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { renderTemplate, validateFlowTemplates, stepNames, slugStepName } = require('../out/flowTemplate.js');

const step = (name, ...agents) => ({ name, agents: agents.map(([n, text, files = []]) => ({ name: n, text, files })) });

test('renderTemplate: variáveis novas, antigas e de etapas nomeadas', () => {
  const steps = new Map();
  steps.set('pesquisa', step('pesquisa', ['GPT', 'achados']));
  const previous = step('revisao', ['Claude', 'revisado'], ['Llama', 'outro', ['a.txt']]);
  steps.set('revisao', previous);
  const out = renderTemplate('{{input}}|{pergunta}|{{ steps.pesquisa.output }}|{{steps.pesquisa.agents}}|{agente}|{{previous.agents}}', {
    question: 'Q',
    previous,
    steps,
  });
  assert.equal(out, 'Q|Q|achados|GPT|Claude, Llama|Claude, Llama');
  const multi = renderTemplate('{resposta}', { question: 'Q', previous, steps });
  assert.equal(multi, '### Claude\nrevisado\n\n### Llama\noutro\n\n(Arquivos da resposta, anexados: a.txt)');
  assert.equal(renderTemplate('{{previous.output}}', { question: 'Q', previous, steps }), multi);
});

test('renderTemplate: passada única (texto das respostas não vira variável) e sem $& especial', () => {
  const previous = step('a', ['X', 'resposta com {{input}} e {pergunta} e $& dentro']);
  const out = renderTemplate('{{previous.output}} / {{input}}', { question: 'Q$1', previous, steps: new Map([['a', previous]]) });
  assert.equal(out, 'resposta com {{input}} e {pergunta} e $& dentro / Q$1');
});

test('renderTemplate: referência desconhecida fica visível', () => {
  assert.equal(renderTemplate('{{steps.nada.output}} {{outra}}', { question: 'Q', steps: new Map() }), '{{steps.nada.output}} {{outra}}');
});

test('validateFlowTemplates: só etapas anteriores e variáveis conhecidas', () => {
  assert.equal(validateFlowTemplates([{ name: 'a' }, { name: 'b', prompt: '{{steps.a.output}} {{input}} {{previous.agents}} {resposta}' }]), undefined);
  assert.match(validateFlowTemplates([{ name: 'a', prompt: '{{steps.b.output}}' }, { name: 'b' }]), /ainda não rodou/);
  assert.match(validateFlowTemplates([{ name: 'a' }, { name: 'b', prompt: '{{steps.zzz.output}}' }]), /não existe etapa chamada "zzz"/);
  assert.match(validateFlowTemplates([{ name: 'a' }, { name: 'b', prompt: '{{steps.a.texto}}' }]), /variável desconhecida/);
  assert.match(validateFlowTemplates([{ name: 'a', prompt: '{{resposta}}' }]), /variável desconhecida/);
  assert.match(validateFlowTemplates([{ name: 'a', prompt: '{{steps.a.output}}' }]), /ainda não rodou/, 'a própria etapa também não vale');
});

test('stepNames: slug, padrão etapaN, repetidos e inválidos', () => {
  assert.equal(slugStepName('  Revisão de Segurança! '), 'revisao-de-seguranca');
  assert.deepEqual(stepNames([undefined, 'Pesquisa', '', ' ']), ['etapa1', 'pesquisa', 'etapa3', 'etapa4']);
  assert.deepEqual(stepNames(['etapa2', undefined]), ['etapa2', 'etapa2-2'], 'padrão não colide com nome dado');
  assert.throws(() => stepNames(['Pesquisa', 'pesquisa']), /nome "pesquisa"/);
  assert.throws(() => stepNames(['!!!']), /nome inválido/);
});
