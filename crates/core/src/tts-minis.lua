-- Scriptorium: minis stand upright on this map, also on its slopes.
local LOOSE = { Dice = true, Card = true, Deck = true, Bag = true, Infinite = true, Board = true, Tile = true, Coin = true }
local held = {}
local function freeze(piece, on)
  local body = piece.getComponent('Rigidbody')
  if body then body.set('freezeRotation', on) end
end
local function steady(piece)
  if not piece or piece.isDestroyed() or piece.getLock() or LOOSE[piece.type] or held[piece.getGUID()] then return end
  freeze(piece, true)
  -- One that was laid down on purpose stays down.
  if piece.getTransformUp().y > 0.8 then piece.setRotation({ 0, piece.getRotation().y, 0 }) end
end
function onCollisionEnter(info) steady(info.collision_object) end
function onObjectPickUp(_, piece)
  if piece == self then return end
  held[piece.getGUID()] = true
  freeze(piece, false)
end
function onObjectDrop(_, piece)
  held[piece.getGUID()] = nil
  if piece == self then return end
  for _, hit in ipairs(Physics.cast({ origin = piece.getPosition() + Vector(0, 1, 0), direction = { 0, -1, 0 }, max_distance = 50 })) do
    if hit.hit_object == self then return steady(piece) end
  end
end
