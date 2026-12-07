# query-natural-order Specification

## Purpose

Selector-free natural ordering for scalar sequences, mirroring .NET `Order()` / `OrderDescending()`.

## Requirements

### Requirement: Order without selector
The system SHALL provide `order()` and `orderDescending()` on `Queryable`/`SubQueryable` with no arguments, sorting scalar elements by JS natural `<`/`>` order (numbers numeric, strings lexicographic).

#### Scenario: Scalar sort both directions
- **WHEN** running `from([3,1,2]).order().toArray()` and `from([1,2,3]).orderDescending().toArray()`
- **THEN** results are `[1,2,3]` and `[3,2,1]` on both providers.
