-- Migration 002: Categorias iniciais estruturadas (01 a 12)
-- Inserção idempotente sem sobrescrever edições manuais existentes

INSERT INTO categories (code, name, slug, description, sort_order, is_archived, privacy_level)
VALUES
  ('01', 'Vida profissional', '01-vida-profissional', 'Carreira, histórico profissional, lideranças e atribuições.', 1, FALSE, 'private'),
  ('02', 'Projetos e tecnologia', '02-projetos-e-tecnologia', 'Arquitetura de software, sistemas, automações e produtos digitais.', 2, FALSE, 'private'),
  ('03', 'Engenharia e aviação', '03-engenharia-e-aviacao', 'Projetos de engenharia, processos técnicos e aviação.', 3, FALSE, 'private'),
  ('04', 'Supply Chain', '04-supply-chain', 'Cadeia de suprimentos, logística, compras e planejamento.', 4, FALSE, 'private'),
  ('05', 'Qualidade e gestão', '05-qualidade-e-gestao', 'Sistemas de gestão, auditorias, melhoria contínua e indicadores.', 5, FALSE, 'private'),
  ('06', 'Saúde e bem-estar', '06-saude-e-bem-estar', 'Acompanhamento de saúde, hábitos e bem-estar.', 6, FALSE, 'private'),
  ('07', 'Família e vida pessoal', '07-familia-e-vida-pessoal', 'Registros familiares, eventos e memórias pessoais.', 7, FALSE, 'private'),
  ('08', 'Casa e equipamentos', '08-casa-e-equipamentos', 'Manutenção residencial, manuais, garantias e equipamentos.', 8, FALSE, 'private'),
  ('09', 'Estudos e pesquisas', '09-estudos-e-pesquisas', 'Cursos, artigos, anotações técnicas e referências de estudo.', 9, FALSE, 'private'),
  ('10', 'Ideias e planos', '10-ideias-e-planos', 'Rascunhos estratégicos, hipóteses e planos de longo prazo.', 10, FALSE, 'private'),
  ('11', 'Finanças e organização', '11-financas-e-organizacao', 'Planejamento financeiro, documentos fiscais e organização patrimonial.', 11, FALSE, 'private'),
  ('12', 'Outros assuntos', '12-outros-assuntos', 'Registros gerais e conteúdos ainda em triagem.', 12, FALSE, 'private')
ON CONFLICT (slug) DO NOTHING;
